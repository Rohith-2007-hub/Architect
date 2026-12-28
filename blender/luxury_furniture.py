"""
luxury_furniture.py — detailed, dimensionally correct furniture and fixtures.

Each builder works in the local frame of `root`: width on X, depth on Y, front at -Y, wall at
+Y, floor at Z 0. Nothing may leave the lw x ld footprint that the floor plan gives the item.
"""

import math

from furniture_assets import make_empty_group
from shapes import arc, bedding, box, curtain, decor, lathe, loft, oval, slab, soft, tube

PI = math.pi


def _handle(n, x, y, z, length, mats, col, root, vertical=True, mat="brass"):
    """Bar handle standing on two posts in front of a door face at y."""
    h = length / 2
    p0, p1 = ((x, y - 0.026, z - h), (x, y - 0.026, z + h)) if vertical else ((x - h, y - 0.026, z), (x + h, y - 0.026, z))
    tube(f"{n}_bar", [p0, p1], 0.0055, mats[mat], col, root, sides=8)
    for s in (-0.78, 0.78):
        q = (x, y, z + s * h) if vertical else (x + s * h, y, z)
        tube(f"{n}_post{s}", [q, (q[0], y - 0.026, q[2])], 0.004, mats[mat], col, root, sides=6)


def _legs(n, lw, ld, h, inset, r0, r1, mats, col, root, mat="wood_walnut", tip="brass", cy=0.0):
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * (lw / 2 - inset), cy + sy * (ld / 2 - inset)
            lathe(f"{n}_leg{sx}{sy}", [(r0, 0.03), (r1, h)], mats[mat], col, root, (x, y, 0), 10)
            lathe(f"{n}_tip{sx}{sy}", [(r0 * 0.92, 0), (r0 * 1.05, 0.03)], mats[tip], col, root, (x, y, 0), 10)


def _books(n, loc, mats, col, root, count=3, w=0.24):
    x, y, z = loc
    for i, m in enumerate(("fabric_sage", "bed_sheet", "leather_tan", "wood_walnut")[:count]):
        t = 0.030 - 0.005 * (i % 2)
        s = 1 - 0.09 * i
        rot = (0, 0, 0.10 * (-1) ** i)
        box(f"{n}_pg{i}", (w * s - 0.012, w * 0.72 * s - 0.012, t - 0.006), (x + 0.002, y, z + t / 2), mats["bed_sheet"], col, root, 0.001, 1, rot)
        for k in (0, 1):
            box(f"{n}_cv{i}{k}", (w * s, w * 0.72 * s, 0.003), (x, y, z + (0.0015 if k == 0 else t - 0.0015)), mats[m], col, root, 0.001, 1, rot)
        box(f"{n}_sp{i}", (0.004, w * 0.72 * s, t), (x - w * s / 2 * math.cos(rot[2]), y - w * s / 2 * math.sin(rot[2]), z + t / 2), mats[m], col, root, 0.001, 1, rot)
        z += t
    return z


# ---- Living room -------------------------------------------------------------------------
def sofa(root, lw, ld, mats, col, variant=0):
    n = root.name
    fab = mats["sofa_fabric"]
    leg, arm_w = 0.12, min(0.16, lw * 0.10)
    back_t = min(0.17, ld * 0.20)
    _legs(n, lw, ld, leg, 0.075, 0.013, 0.021, mats, col, root)
    # Timber plinth, padded base and wrapped shell.
    box(f"{n}_rail", (lw - 0.05, ld - 0.05, 0.045), (0, 0, leg + 0.012), mats["wood_walnut"], col, root, 0.006, 2)
    box(f"{n}_base", (lw - 0.012, ld - 0.03, 0.17), (0, 0, leg + 0.12), fab, col, root, 0.030, 3)
    box(f"{n}_back", (lw - 0.012, back_t, 0.60), (0, ld / 2 - back_t / 2 - 0.004, leg + 0.36), fab, col, root, 0.050, 4)
    tube(f"{n}_bseam", [(-lw / 2 + 0.05, ld / 2 - back_t - 0.003, leg + 0.645), (lw / 2 - 0.05, ld / 2 - back_t - 0.003, leg + 0.645)], 0.004, mats["seam_dark"], col, root, sides=5)
    for s in (-1, 1):
        ax = s * (lw / 2 - arm_w / 2 - 0.002)
        ay, ad = -0.004, ld - 0.012
        box(f"{n}_arm{s}", (arm_w, ad, 0.46), (ax, ay, leg + 0.265), fab, col, root, 0.045, 4)
        # Piped outline on the arm front, as a sewn panel.
        w2, y = arm_w / 2 - 0.030, ay - ad / 2 + 0.001
        z0, z1 = leg + 0.075, leg + 0.455
        outline = [(ax - w2, y, z0), (ax + w2, y, z0), (ax + w2, y, z1 - 0.03), (ax + w2 - 0.02, y, z1), (ax - w2 + 0.02, y, z1), (ax - w2, y, z1 - 0.03)]
        tube(f"{n}_apipe{s}", outline, 0.0045, fab, col, root, sides=5, closed=True)
    seats = max(1, min(4, int(round((lw - 2 * arm_w) / 0.68))))
    inner = lw - 2 * arm_w - 0.012
    sw, sd = inner / seats, ld - back_t - 0.03
    z_seat = leg + 0.195
    for i in range(seats):
        x = -inner / 2 + (i + 0.5) * sw
        a, fl = ("a", "b")[i % 2], i % 3 == 1
        soft(f"{n}_seat{i}", f"seat_{a}", (sw - 0.006, sd, 0.20), (x, -ld / 2 + 0.018 + sd / 2, z_seat + 0.085), fab, col, root, None, fab, 0.0045, fl)
        soft(f"{n}_bk{i}", f"back_{a}", (sw - 0.012, 0.44, 0.19), (x, ld / 2 - back_t - 0.085, z_seat + 0.365), fab, col, root, (PI / 2 - 0.17, 0, 0), fab, 0.0045, fl)
    y = ld / 2 - back_t - 0.235
    zc = z_seat + 0.335
    sz = min(0.44, sw * 0.72)
    if lw >= 1.3:
        for s, (kind, mat) in zip((-1, 1), (("cushion_a", "cushion_rust"), ("cushion_b", "cushion_cream"))):
            soft(f"{n}_cush{s}", kind, (sz, sz, 0.15), (s * (inner / 2 - sz * 0.50), y, zc), mats[mat], col, root, (PI / 2 - 0.30, 0, -s * 0.30), mats[mat], 0.0035)
    if lw >= 1.9:
        soft(f"{n}_cush2", "cushion_b", (sz * 0.86, sz * 0.86, 0.13), (-(inner / 2 - sz * 1.22), y - 0.06, zc - 0.035), mats["cushion_pattern"], col, root, (PI / 2 - 0.36, 0, 0.12), None)
        # Knitted throw folded over the seat and front edge.
        x = inner / 2 - sw * 0.52
        yf = -ld / 2 + 0.014
        zt = z_seat + 0.182
        prof = [(yf + sd * 0.62, zt - 0.004), (yf + sd * 0.30, zt + 0.004), (yf + 0.06, zt - 0.004), (yf + 0.012, zt - 0.030), (yf + 0.004, zt - 0.09), (yf + 0.004, zt - 0.20)]
        rings = [[(x - 0.17, py - 0.0, pz + 0.007), (x - 0.17, py, pz), (x + 0.17, py, pz), (x + 0.17, py, pz + 0.007)] for py, pz in prof]
        loft(f"{n}_throw", rings, mats["bed_throw"], col, root)


def tv_unit(root, lw, ld, mats, col, needs_stand=False):
    n = root.name
    back = ld / 2 - (0.030 if needs_stand else 0.0)
    d = min(0.42, ld - 0.012 - (ld / 2 - back))
    cy = back - d / 2
    z0, h = 0.24, 0.34
    if needs_stand:
        box(f"{n}_panel", (lw, 0.028, 2.10), (0, ld / 2 - 0.014, 1.05), mats["wood_walnut"], col, root, 0.003)
    # Wall-hung console: walnut carcass, gloss drawers between shadow gaps, stone top, LED below.
    box(f"{n}_carc", (lw, d - 0.022, h), (0, cy + 0.011, z0 + h / 2), mats["wood_walnut"], col, root, 0.003)
    slab(f"{n}_top", lw, d, 0.022, (0, cy, z0 + h + 0.011), mats["slab_white"], col, root, 24)
    k = max(2, min(4, int(round(lw / 0.50))))
    pw = (lw - 0.024) / k
    fy = cy - d / 2 + 0.010
    for i in range(k):
        x = -(lw - 0.024) / 2 + (i + 0.5) * pw
        if i % 2 == (k % 2 == 0 and i >= k // 2):
            for j in range(2):
                box(f"{n}_dr{i}{j}", (pw - 0.005, 0.018, h / 2 - 0.014), (x, fy, z0 + h * (0.27 + 0.46 * j)), mats["lacquer_white"], col, root, 0.0025, 2)
                box(f"{n}_dh{i}{j}", (pw * 0.42, 0.010, 0.006), (x, fy - 0.013, z0 + h * (0.27 + 0.46 * j) + h / 4 - 0.018), mats["brass"], col, root, 0.002)
        else:  # fluted timber door
            fl = max(6, int(pw / 0.030))
            for j in range(fl):
                fx = x - pw / 2 + (j + 0.5) * pw / fl
                box(f"{n}_fl{i}_{j}", (pw / fl - 0.004, 0.018, h - 0.020), (fx, fy, z0 + h / 2), mats["wood_oak"], col, root, 0.005, 1, None, "z")
    box(f"{n}_led", (lw - 0.10, 0.012, 0.008), (0, back - 0.05, z0 - 0.005), mats["cove_glow"], col, root, 0)
    # Television with a thin metal rim, floating clear of the wall over a soft backlight.
    tw = min(1.45, lw * 0.80)
    th = tw * 0.5625
    top = z0 + h + 0.022
    tz = max(1.16, top + 0.20 + th / 2)
    ty = back - 0.075
    box(f"{n}_tvhalo", (tw - 0.10, 0.010, th - 0.10), (0, back - 0.040, tz), mats["tv_halo"], col, root, 0)
    box(f"{n}_tvarm", (0.30, 0.040, 0.22), (0, back - 0.022, tz), mats["appliance_black"], col, root, 0.003)
    box(f"{n}_tvbody", (tw, 0.028, th), (0, ty, tz), mats["appliance_black"], col, root, 0.004, 2)
    box(f"{n}_tvscr", (tw - 0.010, 0.004, th - 0.018), (0, ty - 0.0145, tz + 0.003), mats["tv_screen"], col, root, 0.001)
    box(f"{n}_sbar", (tw * 0.66, 0.075, 0.052), (0, cy - 0.04, top + 0.027), mats["appliance_black"], col, root, 0.014, 3)
    # Shelf above with a lit underside, and a few well-spaced objects.
    sz = tz + th / 2 + 0.24
    if sz < 2.15:
        sw = lw * 0.62
        sx = -lw * 0.19
        box(f"{n}_shelf", (sw, 0.19, 0.030), (sx, back - 0.100, sz), mats["wood_walnut"], col, root, 0.003)
        box(f"{n}_shled", (sw - 0.06, 0.010, 0.006), (sx, back - 0.150, sz - 0.017), mats["cove_glow"], col, root, 0)
        _books(f"{n}_bk", (sx - sw * 0.30, back - 0.10, sz + 0.015), mats, col, root, 3, 0.20)
        decor(f"{n}_ele", "elephant", (sx - sw * 0.02, back - 0.10, sz + 0.015), col, root, 0.13, 0.3)
        decor(f"{n}_vb", "vase_brass", (sx + sw * 0.34, back - 0.10, sz + 0.015), col, root, 0.20)
    if lw >= 1.3:
        decor(f"{n}_plant", "pot_plant", (lw / 2 - 0.15, cy + 0.02, top), col, root, 0.30)


def console(root, lw, ld, mats, col):
    """Slim hall console with a lamp, books and a vase."""
    n = root.name
    h = 0.80
    slab(f"{n}_top", lw, ld, 0.024, (0, 0, h - 0.012), mats["table_marble"], col, root, 20, 0.005, 40)
    box(f"{n}_ap", (lw - 0.06, ld - 0.04, 0.10), (0, 0, h - 0.074), mats["wood_walnut"], col, root, 0.004, 2)
    for s in (-1, 1):
        x = s * lw * 0.36
        ring = [(math.cos(a) * 0.085 * (1 if i % 3 else 0.92), math.sin(a) * min(0.085, ld * 0.3) * (1 if i % 3 else 0.92)) for i, a in enumerate(k * math.tau / 48 for k in range(48))]
        loft(f"{n}_col{s}", [[(px, py, z) for px, py in ring] for z in (0.012, h - 0.124)], mats["wood_walnut"], col, root, (x, 0, 0))
        loft(f"{n}_ft{s}", [oval(0.09, min(0.09, ld * 0.32), z, 24) for z in (0, 0.012)], mats["brass"], col, root, (x, 0, 0))
    decor(f"{n}_v", "vase_round", (lw * 0.34, 0, h), col, root, 0.30)
    z = _books(f"{n}_bk", (0, 0, h), mats, col, root, 3, 0.24)
    decor(f"{n}_e", "elephant", (0, 0, z), col, root, 0.10, 0.4)
    lathe(f"{n}_lb", [(0.055, 0), (0.057, 0.010), (0.030, 0.022), (0.066, 0.085), (0.076, 0.140), (0.050, 0.205), (0.016, 0.235), (0.012, 0.25)], mats["ceramic_sage"], col, root, (-lw * 0.33, 0, h), 22)
    tube(f"{n}_ln", [(-lw * 0.33, 0, h + 0.24), (-lw * 0.33, 0, h + 0.34)], 0.006, mats["brass"], col, root)
    lathe(f"{n}_bb", [(0.012, 0.0), (0.030, 0.035), (0.022, 0.065), (0.001, 0.075)], mats["lamp_glow"], col, root, (-lw * 0.33, 0, h + 0.30), 10)
    lathe(f"{n}_sh", [(0.145, 0.0), (0.110, 0.20)], mats["lamp_shade"], col, root, (-lw * 0.33, 0, h + 0.27), 28, cap_bottom=False)


def coffee_table(root, lw, ld, mats, col):
    n = root.name
    h, t = 0.40, 0.030
    # Bookmatched stone top on two fluted walnut plinths, with a slim brass reveal.
    slab(f"{n}_top", lw, ld, t, (0, 0, h - t / 2), mats["table_marble"], col, root, 7, 0.008, 52)
    slab(f"{n}_rev", lw - 0.07, ld - 0.07, 0.012, (0, 0, h - t - 0.006), mats["brass"], col, root, 7, 0.002, 36)
    rx, ry = min(0.17, lw * 0.18), min(0.17, ld * 0.33)
    for s in ((-1, 1) if lw > 0.8 else (0,)):
        cx = s * (lw / 2 - rx - 0.10)
        ring = []
        for i in range(72):
            a = i * math.tau / 72
            r = 1.0 if i % 3 else 0.93
            ring.append((rx * r * math.cos(a), ry * r * math.sin(a)))
        loft(f"{n}_drum{s}", [[(x, y, z) for x, y in ring] for z in (0.012, h - t - 0.012)], mats["wood_walnut"], col, root, (cx, 0, 0))
        loft(f"{n}_foot{s}", [oval(rx * 0.9, ry * 0.9, z, 24) for z in (0, 0.012)], mats["brass"], col, root, (cx, 0, 0))
    if lw >= 0.7:
        z = _books(f"{n}_bk", (-lw * 0.24, ld * 0.03, h), mats, col, root, 2, min(0.27, ld * 0.44))
        decor(f"{n}_ele", "elephant", (-lw * 0.24, ld * 0.03, z), col, root, 0.085, 0.6)
    tr = min(0.17, ld * 0.30)
    tx = lw * 0.18
    lathe(f"{n}_tray", [(tr * 0.96, 0), (tr, 0.004), (tr, 0.020), (tr * 0.965, 0.020), (tr * 0.955, 0.007), (0.001, 0.007)], mats["brass"], col, root, (tx, 0, h), 28)
    decor(f"{n}_vase", "vase_round", (tx - tr * 0.36, tr * 0.22, h + 0.007), col, root, 0.21)
    lathe(f"{n}_candle", [(0.034, 0), (0.036, 0.003), (0.036, 0.075), (0.032, 0.078), (0.031, 0.060), (0.001, 0.060)], mats["ceramic"], col, root, (tx + tr * 0.42, -tr * 0.25, h + 0.007), 18)


def side_table(root, lw, ld, mats, col):
    n = root.name
    h, leg = 0.54, 0.15
    d = ld - 0.034
    cy = 0.017
    _legs(n, lw, d, leg, 0.045, 0.009, 0.015, mats, col, root, cy=cy)
    bh = h - leg - 0.020
    box(f"{n}_body", (lw, d - 0.018, bh), (0, cy + 0.009, leg + bh / 2), mats["wood_walnut"], col, root, 0.004, 2)
    slab(f"{n}_top", lw, d, 0.020, (0, cy, h - 0.010), mats["table_marble"], col, root, 14, 0.005, 36)
    fy = cy - d / 2 + 0.009
    for j in range(2):
        z = leg + bh * (0.255 + 0.49 * j)
        box(f"{n}_dr{j}", (lw - 0.024, 0.018, bh / 2 - 0.012), (0, fy, z), mats["wood_walnut" if j else "wood_walnut"], col, root, 0.003, 2)
        _handle(f"{n}_h{j}", 0, fy - 0.009, z + bh * 0.13, min(0.16, lw * 0.4), mats, col, root, False)
    # Turned ceramic lamp with an open linen shade and a warm bulb.
    s = min(1.0, min(lw, d) / 0.40)
    lx, ly = -lw * 0.14, cy + d * 0.12
    lathe(f"{n}_lb", [(0.050 * s, 0), (0.052 * s, 0.010), (0.030 * s, 0.020), (0.060 * s, 0.075), (0.070 * s, 0.120), (0.052 * s, 0.170), (0.018 * s, 0.200), (0.014 * s, 0.215)], mats["ceramic_sage"], col, root, (lx, ly, h), 20)
    tube(f"{n}_ln", [(lx, ly, h + 0.21), (lx, ly, h + 0.30)], 0.006, mats["brass"], col, root)
    lathe(f"{n}_bulb", [(0.012, 0.0), (0.030 * s, 0.035), (0.022 * s, 0.065), (0.001, 0.075)], mats["lamp_glow"], col, root, (lx, ly, h + 0.255), 10)
    lathe(f"{n}_shade", [(0.128 * s, 0.0), (0.094 * s, 0.185)], mats["lamp_shade"], col, root, (lx, ly, h + 0.225), 28, cap_bottom=False)
    for zz, rr in ((0.0, 0.129), (0.185, 0.095)):
        tube(f"{n}_rim{zz}", [(lx + rr * s * math.cos(i * math.tau / 24), ly + rr * s * math.sin(i * math.tau / 24), h + 0.225 + zz) for i in range(24)], 0.003, mats["brass"], col, root, sides=5, closed=True)
    if lw >= 0.36:
        _books(f"{n}_bk", (lw * 0.24, cy - d * 0.16, h), mats, col, root, 2, 0.14)


# ---- Bedroom -----------------------------------------------------------------------------
def bed(root, lw, ld, mats, col, master=False):
    n = root.name
    hb_t = 0.11
    leg, rail = 0.10, 0.22
    head = mats["headboard_fabric" if master else "headboard_linen"]
    hy = ld / 2 - hb_t
    _legs(n, lw, ld - 0.1, leg + 0.02, 0.10, 0.018, 0.028, mats, col, root, cy=-0.05)
    # Polished walnut side rails and foot rail with rounded edges, around a recessed platform.
    for s in (-1, 1):
        box(f"{n}_rail{s}", (0.040, ld - hb_t, rail), (s * (lw / 2 - 0.020), -hb_t / 2, leg + rail / 2), mats["wood_walnut_gloss"], col, root, 0.010, 3, None, "y")
    box(f"{n}_foot", (lw - 0.08, 0.040, rail), (0, -ld / 2 + 0.020, leg + rail / 2), mats["wood_walnut_gloss"], col, root, 0.010, 3)
    box(f"{n}_deck", (lw - 0.08, ld - hb_t - 0.04, 0.04), (0, -hb_t / 2 + 0.02, leg + rail - 0.045), mats["wood_oak"], col, root, 0)
    # Headboard: walnut frame, channel-tufted upholstery, warm light washing the wall behind.
    hh = 1.18
    box(f"{n}_hbf", (lw, 0.035, hh), (0, ld / 2 - 0.0305, hh / 2 + 0.02), mats["wood_walnut_gloss"], col, root, 0.006, 2)
    box(f"{n}_hbl", (lw - 0.06, 0.010, 0.012), (0, ld / 2 - 0.006, hh + 0.012), mats["cove_glow"], col, root, 0)
    ch = max(5, int(round((lw - 0.05) / 0.155)))
    cw = (lw - 0.05) / ch
    for i in range(ch):
        x = -(lw - 0.05) / 2 + (i + 0.5) * cw
        r = 0.045
        z0, z1 = leg + rail - 0.02, hh - 0.012
        rings = []
        for z, k in ((z0, 0.55), (z0 + 0.03, 0.95), (z0 + 0.2, 1.0), ((z0 + z1) / 2, 1.0), (z1 - 0.10, 1.0), (z1 - 0.03, 0.90), (z1, 0.45)):
            rings.append([(x - cw / 2 + 0.001 + (cw - 0.002) * u, hy + 0.062 - (0.012 + r * k) * math.sin(PI * min(max(u, 0.02), 0.98)) ** 0.55, z) for u in (0, .08, .2, .35, .5, .65, .8, .92, 1)]
                         + [(x + cw / 2 - 0.001, hy + 0.064, z), (x - cw / 2 + 0.001, hy + 0.064, z)])
        loft(f"{n}_ch{i}", rings, head, col, root)
    # Mattress with corded edges under a fitted sheet.
    mw, md, mh = lw - 0.10, ld - hb_t - 0.055, 0.24
    my = -hb_t / 2 + 0.018
    z0 = leg + rail - 0.025
    top = z0 + mh
    box(f"{n}_matt", (mw, md, mh), (0, my, z0 + mh / 2), mats["bed_sheet"], col, root, 0.050, 4)
    for z in (z0 + 0.05, top - 0.045):
        ring = [(x, y + my, z) for x, y, _ in oval(mw / 2 + 0.001, md / 2 + 0.001, 0, 48, 26)]
        tube(f"{n}_cord{z:.2f}", ring, 0.004, mats["bed_sheet"], col, root, sides=5, closed=True)
    lim = (lw - 0.004, 2 * (ld / 2 + my) - 0.004)  # symmetrical about the mattress centre
    bedding(f"{n}_duvet", "duvet", (mw, md), lim, top, mats["bed_duvet"], col, root, 0.030, mh - 0.03, my)
    # Turned-back sheet at the head of the quilt.
    yb = my + md * (-0.36 / 1.95 + 0.76 / 1.95 + 0.02)
    prof = [(yb - 0.20, 0.050), (yb - 0.19, 0.058), (yb - 0.02, 0.060), (yb + 0.02, 0.048), (yb + 0.03, 0.026), (yb + 0.01, 0.010), (yb - 0.05, 0.004)]
    m = 40
    rows = []
    for j, (py, pz) in enumerate(prof):
        row = []
        for i in range(m + 1):
            u = i / m * 2 - 1
            x = u * (mw / 2 + 0.018)
            edge = max(0.0, abs(u) - 0.94) / 0.06
            row.append((x, py + 0.008 * math.sin(u * 11 + j), top + pz + 0.004 * math.sin(u * 17 + j * 0.9) - 0.055 * edge ** 2))
        rows.append(row + [(p[0], p[1], p[2] - 0.004) for p in reversed(row)])
    loft(f"{n}_fold", rows, mats["bed_sheet"], col, root)
    bedding(f"{n}_throw", "throw", (mw + 0.012, md + 0.012), lim, top, mats["bed_throw"], col, root, 0.052, mh - 0.06, my)
    # Pillows: a leaning pair in white, a pair in the quilt colour, one lumbar accent.
    pairs = (-1, 1) if lw >= 1.30 else (0,)
    pw = min(0.70, (mw - 0.06) / len(pairs))
    ph = hy - 0.02
    for s in pairs:
        x = s * (pw / 2 + 0.008)
        k = "pillow_a" if s >= 0 else "pillow_b"
        soft(f"{n}_p1{s}", k, (pw, 0.46, 0.17), (x, ph - 0.115, top + 0.225), mats["bed_pillow"], col, root, (1.02, 0, 0.02 * s), mats["bed_pillow"], 0.003)
        soft(f"{n}_p2{s}", "pillow_b" if s >= 0 else "pillow_a", (pw * 0.94, 0.44, 0.16), (x * 0.97, ph - 0.30, top + 0.175), mats["bed_sham"], col, root, (0.80, 0, -0.03 * s), mats["bed_sham"], 0.003, True)
    if lw >= 1.30:
        soft(f"{n}_lum", "lumbar", (min(0.62, mw * 0.40), 0.30, 0.13), (0, ph - 0.50, top + 0.155), mats["cushion_rust" if master else "cushion_pattern"], col, root, (0.86, 0, 0), mats["brass" if master else "cushion_cream"], 0.0028)


def wardrobe(root, lw, ld, mats, col, height=2.30):
    n = root.name
    dt = 0.020
    d = ld - dt - 0.034
    cy = 0.027
    h = height
    box(f"{n}_plinth", (lw - 0.02, d - 0.06, 0.08), (0, cy + 0.02, 0.04), mats["appliance_black"], col, root, 0.002)
    box(f"{n}_carc", (lw, d, h - 0.08), (0, cy, 0.08 + (h - 0.08) / 2), mats["wood_walnut"], col, root, 0.003, 1, None, "z")
    k = max(2, min(6, int(round(lw / 0.48))))
    dw = (lw - 0.036) / k
    fy = cy - d / 2 - dt / 2 - 0.001
    z0, z1 = 0.095, h - 0.018
    loft_z = z1 - 0.36
    mirror = k // 2 if k >= 3 else -1
    for i in range(k):
        x = -(lw - 0.036) / 2 + (i + 0.5) * dw
        lower = loft_z - z0 - 0.004
        zc = z0 + lower / 2
        if i == mirror:  # bevelled dressing mirror in a brass frame
            box(f"{n}_mf{i}", (dw - 0.005, dt, lower), (x, fy, zc), mats["brass"], col, root, 0.002)
            box(f"{n}_mg{i}", (dw - 0.028, 0.006, lower - 0.024), (x, fy - dt / 2 - 0.001, zc), mats["mirror"], col, root, 0.003, 1)
        elif i % 2 == 0:  # gloss lacquer
            box(f"{n}_d{i}", (dw - 0.005, dt, lower), (x, fy, zc), mats["wardrobe"], col, root, 0.003, 2)
        else:  # vertical fluted walnut
            f = max(6, int(dw / 0.036))
            for j in range(f):
                fx = x - (dw - 0.005) / 2 + (j + 0.5) * (dw - 0.005) / f
                box(f"{n}_f{i}_{j}", ((dw - 0.005) / f - 0.003, dt, lower), (fx, fy, zc), mats["wood_walnut"], col, root, 0.006, 1, None, "z")
        box(f"{n}_l{i}", (dw - 0.005, dt, z1 - loft_z), (x, fy, (loft_z + z1) / 2), mats["wardrobe"], col, root, 0.003, 2)
        side = 1 if i % 2 == 0 else -1
        _handle(f"{n}_h{i}", x + side * (dw / 2 - 0.045), fy - dt / 2 - (0.004 if i == mirror else 0), 1.10, 0.42, mats, col, root)


def dressing_table(root, lw, ld, mats, col):
    n = root.name
    h = 0.76
    d = ld - 0.03
    cy = 0.015
    # Drawer deck on slim legs, with an arched mirror and halo light.
    _legs(n, lw, d, h - 0.15, 0.045, 0.010, 0.017, mats, col, root, cy=cy)
    box(f"{n}_deck", (lw, d - 0.018, 0.13), (0, cy + 0.009, h - 0.085), mats["wood_walnut"], col, root, 0.004, 2)
    slab(f"{n}_top", lw, d, 0.020, (0, cy, h - 0.010), mats["table_marble"], col, root, 18, 0.005, 36)
    fy = cy - d / 2 + 0.009
    for s in (-1, 1):
        box(f"{n}_dr{s}", (lw / 2 - 0.016, 0.018, 0.112), (s * lw / 4, fy, h - 0.085), mats["lacquer_white"], col, root, 0.003, 2)
        lathe(f"{n}_kb{s}", [(0.006, 0), (0.005, 0.010), (0.013, 0.018), (0.013, 0.024), (0.001, 0.027)], mats["brass"], col, root, (s * lw / 4, fy - 0.009, h - 0.085), 14, rot=(PI / 2, 0, 0))
    mw, mh = min(0.62, lw * 0.70), 0.92
    zc = h + 0.12
    def arch(w, hh, y):
        r = w / 2
        pts = [(-r, y, 0), (r, y, 0)] + [(r * math.cos(a), y, hh - r + r * math.sin(a)) for a in [PI * i / 18 for i in range(19)]]
        return pts
    back = ld / 2
    loft(f"{n}_halo", [arch(mw - 0.05, mh - 0.05, y) for y in (0.0, -0.008)], mats["cove_glow"], col, root, (0, back - 0.004, zc + 0.025))
    loft(f"{n}_mf", [arch(mw, mh, y) for y in (0.0, -0.022)], mats["brass"], col, root, (0, back - 0.016, zc))
    loft(f"{n}_mg", [arch(mw - 0.030, mh - 0.030, y) for y in (0.0, -0.004)], mats["mirror"], col, root, (0, back - 0.038, zc + 0.015))
    decor(f"{n}_v", "vase_brass", (-lw * 0.36, cy + 0.03, h), col, root, 0.17)
    for i, (dx, r, hh, m) in enumerate(((0.30, 0.020, 0.09, "ceramic_sage"), (0.36, 0.016, 0.12, "brass"), (0.40, 0.024, 0.05, "ceramic"))):
        lathe(f"{n}_b{i}", [(r, 0), (r, hh * 0.7), (r * 0.4, hh * 0.8), (r * 0.45, hh), (0.001, hh)], mats[m], col, root, (lw * dx, cy + 0.02 - 0.05 * (i % 2), h), 14)
    # Upholstered stool tucked under the deck.
    r = min(0.17, lw * 0.2, d * 0.45)
    sy = -ld / 2 + r + 0.03
    lathe(f"{n}_st", [(r * 0.80, 0.0), (r * 0.80, 0.030)], mats["brass"], col, root, (0, sy, 0), 26, cap_top=True)
    lathe(f"{n}_ss", [(r * 0.90, 0.030), (r, 0.06), (r, 0.37), (r * 0.97, 0.41), (r * 0.80, 0.432), (r * 0.4, 0.440), (0.001, 0.440)], mats["headboard_fabric"], col, root, (0, sy, 0), 26)


# ---- Dining ------------------------------------------------------------------------------
def _chair(cg, mats, col, w=0.44, d=0.44):
    n = cg.name
    for sx in (-1, 1):
        lathe(f"{n}_lf{sx}", [(0.011, 0), (0.017, 0.40)], mats["wood_walnut"], col, cg, (sx * (w / 2 - 0.035), -d / 2 + 0.045, 0), 8)
        tube(f"{n}_lb{sx}", [(sx * (w / 2 - 0.035), d / 2 - 0.020, 0), (sx * (w / 2 - 0.035), d / 2 - 0.055, 0.40), (sx * (w / 2 - 0.040), d / 2 - 0.050, 0.62)], 0.014, mats["wood_walnut"], col, cg, sides=8)
    box(f"{n}_fr", (w - 0.04, d - 0.06, 0.035), (0, -0.005, 0.405), mats["wood_walnut"], col, cg, 0.008, 2)
    soft(f"{n}_seat", "seat_a", (w, d - 0.02, 0.105), (0, -0.01, 0.462), mats["dining_fabric"], col, cg, None, mats["dining_fabric"], 0.0035)
    # Curved, padded back: concave towards the sitter, thicker at the lumbar.
    rings = []
    for z, thick, lean in ((0.555, 0.010, 0.0), (0.565, 0.034, 0.0), (0.66, 0.050, 0.008), (0.78, 0.044, 0.018), (0.875, 0.032, 0.026), (0.888, 0.010, 0.027)):
        front, back = [], []
        k = 1.0 - 0.10 * max(0.0, (z - 0.80) / 0.09) ** 2 - 0.05 * max(0.0, (0.60 - z) / 0.045)  # softly rounded corners
        for i in range(11):
            u = i / 10 * 2 - 1
            x = u * (w / 2 - 0.004) * k
            bow = 0.050 * u * u
            taper = (1 - abs(u) ** 6) * 0.9 + 0.1
            yb = d / 2 - 0.052 + lean - bow
            front.append((x, yb - thick * taper, z))
            back.append((x, yb + 0.016 * taper, z))
        rings.append(front + back[::-1])
    loft(f"{n}_back", rings, mats["dining_fabric"], col, cg)
    # Centre seam on the back pad.
    tube(f"{n}_seam", [(0, d / 2 - 0.052 + l - t - 0.0005, z) for z, t, l in ((0.57, 0.034, 0.0), (0.66, 0.050, 0.008), (0.78, 0.044, 0.018), (0.872, 0.032, 0.026))], 0.0022, mats["seam_dark"], col, cg, sides=5)


def _place_setting(n, x, y, z, ang, mats, col, root):
    g = make_empty_group(n, (x, y, z), col, root)
    g.rotation_euler = (0, 0, ang)
    lathe(f"{n}_mat", [(0.165, 0), (0.165, 0.003)], mats["cushion_cream"], col, g, (0, 0, 0), 28, cap_top=True)
    lathe(f"{n}_pl", [(0.075, 0.003), (0.080, 0.006), (0.128, 0.018), (0.130, 0.021), (0.126, 0.021), (0.080, 0.010), (0.001, 0.009)], mats["ceramic"], col, g, (0, 0, 0), 28)
    lathe(f"{n}_bw", [(0.030, 0.010), (0.052, 0.030), (0.062, 0.055), (0.059, 0.055), (0.045, 0.030), (0.001, 0.018)], mats["ceramic_sage"], col, g, (0, 0, 0), 22)
    lathe(f"{n}_gl", [(0.026, 0), (0.030, 0.004), (0.034, 0.105), (0.032, 0.105), (0.027, 0.012), (0.001, 0.010)], mats["glassware"], col, g, (0.135, 0.12, 0), 16)
    for dx, w in ((-0.148, 0.020), (0.148, 0.018), (0.170, 0.012)):
        box(f"{n}_c{dx}", (0.007, 0.15, 0.003), (dx, -0.02, 0.005), mats["steel"], col, g, 0.001)
        box(f"{n}_e{dx}", (w, 0.045, 0.003), (dx, 0.070, 0.005), mats["steel"], col, g, 0.001)


def dining(root, lw, ld, mats, col):
    n = root.name
    long_x = lw >= ld
    g = make_empty_group(f"{n}_g", (0, 0, 0), col, root)
    if not long_x:
        g.rotation_euler = (0, 0, PI / 2)
    L, W = max(lw, ld), min(lw, ld)
    cd = 0.44
    # Chairs are half tucked in, so the table keeps its real width inside the plan footprint.
    td = max(0.66, min(0.95, W - 2 * cd + 0.36))
    ends = L >= 2.15
    tl = max(0.85, min(L - (0.52 if ends else 0.06), L * 0.92))
    h = 0.76
    top = "table_marble" if tl >= 1.45 else "wood_walnut_gloss"
    slab(f"{n}_top", tl, td, 0.032, (0, 0, h - 0.016), mats[top], col, g, 9, 0.010, 56)
    slab(f"{n}_sub", tl - 0.10, td - 0.10, 0.030, (0, 0, h - 0.047), mats["wood_walnut"], col, g, 9, 0.004, 40)
    for s in (-1, 1):  # splayed blade legs joined by a stretcher
        x = s * (tl / 2 - 0.20)
        for t in (-1, 1):
            rings = [[(x + dx, t * (td * 0.5 - 0.10 - 0.10 * z) + dy, z * (h - 0.06)) for dx, dy in ((-0.028, -0.045), (0.028, -0.045), (0.028, 0.045), (-0.028, 0.045))] for z in (0, 1)]
            loft(f"{n}_lg{s}{t}", rings, mats["wood_walnut"], col, g, smooth=False)
        box(f"{n}_st{s}", (0.050, td - 0.34, 0.045), (x, 0, h - 0.10), mats["wood_walnut"], col, g, 0.006, 2)
    box(f"{n}_str", (tl - 0.42, 0.040, 0.050), (0, 0, h - 0.10), mats["wood_walnut"], col, g, 0.006, 2)
    side = 2 if tl < 1.55 else 3
    seats = []
    for s in (-1, 1):
        for i in range(side):
            x = ((i + 0.5) / side - 0.5) * (tl - 0.10)
            seats.append((x, s * (W / 2 - cd / 2 - 0.004), 0.0 if s > 0 else PI, x, s * (td / 2 - 0.19), 0 if s < 0 else PI))
    if ends:
        for s in (-1, 1):
            seats.append((s * (L / 2 - cd / 2 - 0.004), 0, -PI / 2 if s > 0 else PI / 2, None, None, None))
    for i, (x, y, r, px, py, pr) in enumerate(seats):
        cg = make_empty_group(f"{n}_c{i}", (x, y, 0), col, g)
        cg.rotation_euler = (0, 0, r)
        _chair(cg, mats, col, min(0.46, (tl - 0.10) / side - 0.03) if px is not None else 0.44, cd)
        if px is not None:
            _place_setting(f"{n}_ps{i}", px, py, h, pr, mats, col, g)
    box(f"{n}_run", (tl * 0.62, 0.26, 0.003), (0, 0, h + 0.002), mats["cushion_cream"], col, g, 0)
    decor(f"{n}_vase", "vase_tall", (0.02, 0, h + 0.003), col, g, 0.30)
    if tl > 1.2:
        lathe(f"{n}_bowl", [(0.045, 0), (0.050, 0.006), (0.105, 0.045), (0.125, 0.075), (0.120, 0.075), (0.090, 0.040), (0.001, 0.014)], mats["wood_oak"], col, g, (0.27, 0, h + 0.003), 26)
        for i, (a, m) in enumerate(((0.3, "fruit_orange"), (2.3, "fruit_green"), (4.4, "fruit_orange"))):
            lathe(f"{n}_fr{i}", [(0.012, 0), (0.030, 0.012), (0.036, 0.034), (0.028, 0.058), (0.010, 0.066), (0.001, 0.062)], mats[m], col, g, (0.27 + 0.045 * math.cos(a), 0.045 * math.sin(a), h + 0.030), 14)


def pendants(name, x, y, ceil_z, table_z, spread, along_x, mats, col, parent):
    """Row of three spun-metal pendants over a dining table (Blender coordinates)."""
    for i in (-1, 0, 1):
        px, py = (x + i * spread, y) if along_x else (x, y + i * spread)
        z = table_z + 0.78
        lathe(f"{name}_can{i}", [(0.045, 0), (0.045, 0.02)], mats["brass"], col, parent, (px, py, ceil_z - 0.022), 16)
        tube(f"{name}_cord{i}", [(px, py, z + 0.19), (px, py, ceil_z - 0.02)], 0.0028, mats["appliance_black"], col, parent, sides=5)
        lathe(f"{name}_sh{i}", [(0.125, 0.0), (0.122, 0.03), (0.085, 0.11), (0.030, 0.165), (0.016, 0.195), (0.001, 0.196)], mats["pendant_shell"], col, parent, (px, py, z), 26, cap_bottom=False)
        lathe(f"{name}_in{i}", [(0.121, 0.002), (0.080, 0.105), (0.001, 0.150)], mats["brass"], col, parent, (px, py, z), 20, cap_bottom=False)
        lathe(f"{name}_bl{i}", [(0.001, 0.0), (0.032, 0.022), (0.030, 0.055), (0.012, 0.085)], mats["lamp_glow"], col, parent, (px, py, z + 0.012), 12)


# ---- Kitchen -----------------------------------------------------------------------------
def _split(length, cuts, target):
    """Cabinet module edges along the run, with a module centred on every hob / sink."""
    edges = {-length / 2, length / 2}
    for a, b, _, _, _ in cuts:
        edges |= {max(-length / 2, a), min(length / 2, b)}
    e = sorted(edges)
    out = []
    for a, b in zip(e, e[1:]):
        k = max(1, int(round((b - a) / target)))
        out += [(a + (b - a) * i / k, a + (b - a) * (i + 1) / k) for i in range(k)]
    return [(a, b) for a, b in out if b - a > 0.03]


def kitchen_counter(root, lw, ld, mats, col, window_behind=False, cuts=()):
    """cuts: [(u0, u1, y0, y1, kind)] footprints of the hob and sink on this run (local axes)."""
    n = root.name
    ch, t = 0.86, 0.030
    ov = 0.022  # worktop overhang past the doors
    dt = 0.019
    front = -ld / 2 + ov
    bd = ld - ov - dt
    cy = front + dt + bd / 2
    low, gloss = mats["cabinet_lower"], mats["cabinet_upper"]
    sinks = [c for c in cuts if c[4] == "sink"]
    hobs = [c for c in cuts if c[4] == "stove"]
    box(f"{n}_toe", (lw, bd - 0.05, 0.10), (0, cy + 0.025, 0.05), mats["appliance_black"], col, root, 0)
    mods = _split(lw, cuts, 0.52)
    body_top = ch - t
    for i, (a, b) in enumerate(mods):
        w, x = b - a, (a + b) / 2
        is_sink = any(c[0] < x < c[1] for c in sinks)
        is_hob = any(c[0] < x < c[1] for c in hobs)
        box(f"{n}_c{i}", (w, bd, body_top - 0.10 - (0.24 if is_sink else 0)), (x, cy, 0.10 + (body_top - 0.10 - (0.24 if is_sink else 0)) / 2), low, col, root, 0)
        fy = front + dt / 2
        z0, z1 = 0.104, body_top - 0.026  # shadow line under the worktop is the finger pull
        g = 0.0015
        if is_hob and w >= 0.42:  # built-in oven below the hob
            ow = min(w - 0.004, 0.60)
            zt = z1
            box(f"{n}_ovf{i}", (ow, dt, zt - z0 - 0.09), (x, fy, (zt + z0 + 0.09) / 2), mats["appliance_black"], col, root, 0.003, 2)
            box(f"{n}_ovg{i}", (ow - 0.07, 0.006, zt - z0 - 0.27), (x, fy - dt / 2 - 0.001, (zt + z0 - 0.06) / 2), mats["oven_glass"], col, root, 0.002)
            box(f"{n}_ovp{i}", (ow - 0.02, 0.006, 0.075), (x, fy - dt / 2 - 0.001, zt - 0.050), mats["steel"], col, root, 0.002)
            box(f"{n}_ovd{i}", (0.10, 0.004, 0.026), (x, fy - dt / 2 - 0.005, zt - 0.050), mats["oven_display"], col, root, 0)
            for s in (-1, 1):
                lathe(f"{n}_ovk{i}{s}", [(0.017, 0), (0.016, 0.018), (0.001, 0.019)], mats["appliance_black"], col, root, (x + s * ow * 0.34, fy - dt / 2 - 0.004, zt - 0.050), 16, rot=(PI / 2, 0, 0))
            tube(f"{n}_ovh{i}", [(x - ow * 0.40, fy - 0.030, zt - 0.115), (x + ow * 0.40, fy - 0.030, zt - 0.115)], 0.007, mats["steel"], col, root, sides=8)
            for s in (-1, 1):
                tube(f"{n}_ovs{i}{s}", [(x + s * ow * 0.36, fy, zt - 0.115), (x + s * ow * 0.36, fy - 0.030, zt - 0.115)], 0.005, mats["steel"], col, root)
            box(f"{n}_ovw{i}", (w - 2 * g, dt, 0.084), (x, fy, z0 + 0.042), low, col, root, 0.002)
        elif i % 3 == 1 and not is_sink:  # drawer stack
            hs = (0.22, 0.30, 0.48)
            z = z1
            for j, s in enumerate(hs):
                hh = (z1 - z0) * s
                box(f"{n}_d{i}{j}", (w - 2 * g, dt, hh - 0.004), (x, fy, z - hh / 2), low, col, root, 0.0025, 2)
                _handle(f"{n}_dh{i}{j}", x, fy - dt / 2, z - min(0.05, hh / 2), min(0.22, w * 0.45), mats, col, root, False)
                z -= hh
        else:
            k = 2 if w > 0.62 or (is_sink and w > 0.5) else 1
            for j in range(k):
                dw = w / k
                dx = a + (j + 0.5) * dw
                box(f"{n}_d{i}{j}", (dw - 2 * g, dt, z1 - z0), (dx, fy, (z0 + z1) / 2), low, col, root, 0.0025, 2)
                s = (1 if j == 0 else -1) if k == 2 else (1 if i % 2 == 0 else -1)
                _handle(f"{n}_h{i}{j}", dx + s * (dw / 2 - 0.040), fy - dt / 2, z1 - 0.13, 0.16, mats, col, root)
    # Worktop with a real cut-out for every sink, eased front edge.
    xs = [-lw / 2]
    for a, b, y0, y1, _ in sorted(sinks):
        xs += [a, b]
        for ya, yb in ((-ld / 2, y0), (y1, ld / 2)):
            if yb - ya > 0.004:
                box(f"{n}_tp{a:.2f}{ya:.2f}", (b - a, yb - ya, t), ((a + b) / 2, (ya + yb) / 2, ch - t / 2), mats["countertop"], col, root, 0.003, 2 if ya < y0 - 0.001 else 1)
    xs.append(lw / 2)
    for a, b in zip(xs[::2], xs[1::2]):
        if b - a > 0.004:
            box(f"{n}_t{a:.2f}", (b - a, ld, t), ((a + b) / 2, 0, ch - t / 2), mats["countertop"], col, root, 0.003, 2)
    if not window_behind:
        ud, uz0, uz1 = min(0.34, ld * 0.58), 1.44, 2.14
        uy = ld / 2 - ud / 2
        for i, (a, b) in enumerate(mods):
            w, x = b - a, (a + b) / 2
            if any(c[0] < x < c[1] for c in hobs):
                continue  # the chimney hangs here
            box(f"{n}_u{i}", (w, ud - dt, uz1 - uz0), (x, uy + dt / 2, (uz0 + uz1) / 2), gloss, col, root, 0)
            fy = uy - ud / 2 + dt / 2
            if i % 4 == 2 and w > 0.3:  # smoked glass display cabinet
                box(f"{n}_uf{i}", (w - 0.003, dt * 0.8, uz1 - uz0), (x, fy, (uz0 + uz1) / 2), mats["appliance_black"], col, root, 0.002)
                box(f"{n}_ug{i}", (w - 0.045, 0.006, uz1 - uz0 - 0.045), (x, fy - dt / 2, (uz0 + uz1) / 2), mats["oven_glass"], col, root, 0.001)
            else:
                box(f"{n}_ud{i}", (w - 0.003, dt, uz1 - uz0 + 0.016), (x, fy, (uz0 + uz1) / 2 - 0.008), gloss, col, root, 0.0025, 2)
            box(f"{n}_ul{i}", (w - 0.02, 0.012, 0.007), (x, uy + 0.04, uz0 - 0.004), mats["cove_glow"], col, root, 0)
        box(f"{n}_ucor", (lw, ud - 0.01, 0.05), (0, uy + 0.005, uz1 + 0.026), mats["wood_walnut"], col, root, 0.002)
    # Things people keep out, only where the worktop is free.
    free = [(a, b) for a, b in zip(xs[::2], xs[1::2])]
    for c in hobs:
        free = [q for a, b in free for q in ((a, min(b, c[0])), (max(a, c[1]), b)) if q[1] - q[0] > 0.02]
    free.sort(key=lambda q: q[0] - q[1])
    if free and free[0][1] - free[0][0] >= 0.62 and ld >= 0.5:
        a, b = free[0]
        x = a + 0.31
        yb = ld / 2 - 0.19
        box(f"{n}_mw", (0.46, 0.32, 0.26), (x, yb, ch + 0.136), mats["steel"], col, root, 0.010, 3)
        box(f"{n}_mwg", (0.32, 0.006, 0.20), (x - 0.055, yb - 0.161, ch + 0.136), mats["oven_glass"], col, root, 0.002)
        box(f"{n}_mwp", (0.085, 0.006, 0.20), (x + 0.165, yb - 0.161, ch + 0.136), mats["appliance_black"], col, root, 0.002)
        lathe(f"{n}_mwk", [(0.018, 0), (0.017, 0.014), (0.001, 0.015)], mats["steel"], col, root, (x + 0.165, yb - 0.163, ch + 0.09), 16, rot=(PI / 2, 0, 0))
        if b - a >= 1.05:
            for i, (hh, r) in enumerate(((0.19, 0.050), (0.155, 0.046), (0.12, 0.042))):
                jx = x + 0.36 + i * 0.115
                if jx + r < b - 0.02:
                    lathe(f"{n}_jar{i}", [(r, 0), (r, hh * 0.86), (r * 0.94, hh * 0.88)], mats["ceramic"], col, root, (jx, ld / 2 - 0.10, ch), 20)
                    lathe(f"{n}_lid{i}", [(r * 1.02, 0), (r * 1.02, 0.018), (0.012, 0.020), (0.012, 0.034), (0.001, 0.035)], mats["wood_oak"], col, root, (jx, ld / 2 - 0.10, ch + hh * 0.88), 20)
    elif free and free[0][1] - free[0][0] >= 0.34:
        a, b = free[0]
        box(f"{n}_brd", (0.24, 0.018, 0.34), ((a + b) / 2, ld / 2 - 0.045, ch + 0.172), mats["wood_oak"], col, root, 0.006, 2, (-0.12, 0, 0))


def stove(root, lw, ld, mats, col, window_behind=False):
    n = root.name
    z = 0.860
    w, d = min(lw * 0.96, 0.78), min(ld * 0.86, 0.52)
    slab(f"{n}_glass", w, d, 0.010, (0, 0, z + 0.006), mats["hob_glass"], col, root, 22, 0.003, 40)
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * w * 0.25 - w * 0.03, sy * d * 0.24
            r = min(w, d) * (0.115 if sx * sy > 0 else 0.095)
            lathe(f"{n}_b{sx}{sy}", [(r * 1.05, 0), (r * 1.05, 0.006), (r * 0.62, 0.008), (r * 0.60, 0.020), (0.001, 0.021)], mats["brass"], col, root, (x, y, z + 0.011), 22)
            lathe(f"{n}_bc{sx}{sy}", [(r * 0.56, 0), (r * 0.54, 0.006), (0.001, 0.007)], mats["appliance_black"], col, root, (x, y, z + 0.031), 18)
            for k in range(2):  # cast-iron pan support
                a = PI / 4 + k * PI / 2
                c, s = math.cos(a) * r * 1.5, math.sin(a) * r * 1.5
                tube(f"{n}_g{sx}{sy}{k}", [(x - c, y - s, z + 0.012), (x - c * 0.94, y - s * 0.94, z + 0.044), (x + c * 0.94, y + s * 0.94, z + 0.044), (x + c, y + s, z + 0.012)], 0.0048, mats["cast_iron"], col, root, sides=5)
    for k in range(4):
        lathe(f"{n}_k{k}", [(0.017, 0), (0.015, 0.020), (0.001, 0.021)], mats["steel"], col, root, (w * 0.435, -d * 0.30 + k * d * 0.20, z + 0.011), 16)
    if window_behind:
        return
    # Slanted black-glass chimney with a steel flue and task lights.
    hw = lw * 0.96
    b = ld / 2
    prof = [(b - 0.002, 1.50), (b - 0.30, 1.50), (b - 0.32, 1.53), (b - 0.12, 1.90), (b - 0.002, 1.90)]
    rings = [[(x, y, zz) for y, zz in prof] for x in (-hw / 2, hw / 2)]
    loft(f"{n}_hood", rings, mats["hob_glass"], col, root, smooth=False)
    box(f"{n}_hoodrim", (hw + 0.002, 0.30, 0.012), (0, b - 0.153, 1.497), mats["steel"], col, root, 0.002)
    for s in (-1, 1):
        box(f"{n}_hl{s}", (0.05, 0.05, 0.004), (s * hw * 0.30, b - 0.20, 1.489), mats["lamp_glow"], col, root, 0)
    box(f"{n}_flue", (min(0.28, lw * 0.42), 0.22, 0.86), (0, b - 0.112, 2.33), mats["steel"], col, root, 0.003, 1, None, "z")


def sink_cut(lw, ld):
    """Bowl opening in the worktop, local to the sink item."""
    return lw * 0.42, ld * 0.33, -ld * 0.05


def sink(root, lw, ld, mats, col):
    n = root.name
    hw, hd, cy = sink_cut(lw, ld)
    z, depth = 0.860, 0.20
    st = mats["steel"]
    r_top = oval(hw, hd, z - 0.004, 40, 10, 0, cy)
    inner = [oval(hw - 0.012, hd - 0.012, z - 0.004, 40, 10, 0, cy), oval(hw - 0.016, hd - 0.016, z - depth + 0.03, 40, 8, 0, cy),
             oval(hw - 0.040, hd - 0.040, z - depth, 40, 6, 0, cy)]
    loft(f"{n}_bowl", [r_top] + inner, st, col, root, cap_bottom=False, cap_top=True)
    loft(f"{n}_out", [oval(hw + 0.0, hd + 0.0, z - depth - 0.01, 40, 10, 0, cy), r_top], st, col, root, cap_top=False)
    lathe(f"{n}_drain", [(0.040, 0), (0.038, 0.004), (0.026, 0.002), (0.001, 0.002)], mats["chrome"], col, root, (0, cy, z - depth), 20)
    # Tall pull-down mixer.
    fy = min(ld / 2 - 0.045, cy + hd + 0.045)
    lathe(f"{n}_fb", [(0.026, 0), (0.026, 0.006), (0.017, 0.012), (0.016, 0.07)], mats["chrome"], col, root, (0, fy, z), 18)
    r = min(0.095, (fy - cy) * 0.5 + 0.02)
    path = [(0, fy, z + 0.06), (0, fy, z + 0.30)] + arc((0, fy - r, z + 0.30), r, 0.0, PI, 10)[1:] + [(0, fy - 2 * r, z + 0.22)]
    tube(f"{n}_neck", path, 0.0105, mats["chrome"], col, root, sides=10)
    lathe(f"{n}_spray", [(0.015, 0), (0.0155, 0.06), (0.011, 0.075)], mats["chrome"], col, root, (0, fy - 2 * r, z + 0.165), 14)
    tube(f"{n}_lev", [(0.014, fy, z + 0.045), (0.045, fy, z + 0.055), (0.085, fy, z + 0.085)], 0.006, mats["chrome"], col, root, sides=8)
    lathe(f"{n}_soap", [(0.026, 0), (0.028, 0.01), (0.027, 0.10), (0.010, 0.118), (0.008, 0.14)], mats["ceramic_sage"], col, root, (hw * 0.72, fy, z), 16)


def fridge(root, lw, ld, mats, col):
    n = root.name
    h, dt = 1.80, 0.055
    bd = ld - dt - 0.040
    cy = ld / 2 - bd / 2
    box(f"{n}_body", (lw - 0.006, bd, h - 0.05), (0, cy, 0.04 + (h - 0.05) / 2), mats["appliance_grey"], col, root, 0.006, 2)
    box(f"{n}_toe", (lw - 0.05, bd - 0.05, 0.04), (0, cy + 0.02, 0.02), mats["appliance_black"], col, root, 0)
    fy = cy - bd / 2 - dt / 2 - 0.004
    split = 0.66
    st = mats["steel"]
    for s in (-1, 1):
        box(f"{n}_d{s}", (lw / 2 - 0.0035, dt, h - split - 0.012), (s * lw / 4, fy, (h + split) / 2), st, col, root, 0.014, 3, None, "z")
        tube(f"{n}_h{s}", [(s * 0.038, fy - dt / 2, split + 0.20), (s * 0.038, fy - dt / 2 - 0.032, split + 0.24), (s * 0.038, fy - dt / 2 - 0.032, h - 0.24), (s * 0.038, fy - dt / 2, h - 0.20)], 0.0095, mats["chrome"], col, root, sides=8)
    for j, (a, b) in enumerate(((0.045, 0.345), (0.351, split - 0.006))):
        box(f"{n}_fz{j}", (lw - 0.004, dt, b - a), (0, fy, (a + b) / 2), st, col, root, 0.014, 3, None, "x")
        z = b - 0.055
        tube(f"{n}_fh{j}", [(-lw * 0.36, fy - dt / 2, z), (-lw * 0.33, fy - dt / 2 - 0.032, z), (lw * 0.33, fy - dt / 2 - 0.032, z), (lw * 0.36, fy - dt / 2, z)], 0.0095, mats["chrome"], col, root, sides=8)
    if lw >= 0.6:  # water dispenser recess
        x = -lw / 4
        box(f"{n}_wd", (0.17, 0.006, 0.30), (x, fy - dt / 2 - 0.001, 1.20), mats["appliance_black"], col, root, 0.002)
        box(f"{n}_wg", (0.14, 0.006, 0.19), (x, fy - dt / 2 - 0.003, 1.165), mats["oven_glass"], col, root, 0.001)
        box(f"{n}_wl", (0.07, 0.003, 0.014), (x, fy - dt / 2 - 0.005, 1.31), mats["oven_display"], col, root, 0)


def washing_machine(root, lw, ld, mats, col):
    n = root.name
    h = 0.85
    bd = ld - 0.030
    cy = 0.015
    fy = cy - bd / 2
    box(f"{n}_body", (lw, bd, h - 0.012), (0, cy, h / 2 + 0.006), mats["appliance_grey"], col, root, 0.014, 3)
    box(f"{n}_ctrl", (lw - 0.02, 0.008, 0.105), (0, fy - 0.003, h - 0.075), mats["appliance_black"], col, root, 0.003)
    box(f"{n}_disp", (0.11, 0.004, 0.034), (lw * 0.20, fy - 0.008, h - 0.075), mats["oven_display"], col, root, 0)
    lathe(f"{n}_dial", [(0.030, 0), (0.028, 0.020), (0.001, 0.021)], mats["chrome"], col, root, (0, fy - 0.006, h - 0.075), 22, rot=(PI / 2, 0, 0))
    r = min(0.19, lw * 0.32)
    lathe(f"{n}_ring", [(r, 0), (r, 0.012), (r * 0.94, 0.022), (r * 0.80, 0.020), (r * 0.78, 0.008)], mats["chrome"], col, root, (0, fy, 0.40), 36, rot=(PI / 2, 0, 0))
    lathe(f"{n}_glass", [(r * 0.79, 0.008), (r * 0.6, 0.016), (r * 0.3, 0.021), (0.001, 0.022)], mats["oven_glass"], col, root, (0, fy, 0.40), 30, rot=(PI / 2, 0, 0))


# ---- Bathroom ----------------------------------------------------------------------------
def wc(root, lw, ld, mats, col):
    n = root.name
    cer = mats["ceramic"]
    w = min(lw, 0.37)
    back = ld / 2 - 0.004
    # Slim cistern panel, wall-hung style rimless bowl with a soft-close seat.
    box(f"{n}_cis", (min(lw, 0.40), 0.145, 0.46), (0, back - 0.0725, 0.63), cer, col, root, 0.024, 4)
    box(f"{n}_lid", (min(lw, 0.405), 0.150, 0.030), (0, back - 0.075, 0.875), cer, col, root, 0.010, 3)
    lathe(f"{n}_btn", [(0.026, 0), (0.026, 0.005), (0.001, 0.006)], mats["chrome"], col, root, (0, back - 0.075, 0.890), 20)
    y1 = back - 0.10
    ln = min(0.56, ld - 0.14)
    yc = y1 - ln / 2
    rings = []
    for z, sx, sy, dy in ((0.0, 0.58, 0.56, 0.085), (0.04, 0.56, 0.55, 0.085), (0.16, 0.62, 0.62, 0.07), (0.27, 0.82, 0.82, 0.03), (0.35, 0.97, 0.97, 0.005), (0.392, 1.0, 1.0, 0.0), (0.400, 0.985, 0.985, 0.0)):
        rings.append(oval(w / 2 * sx, ln / 2 * sy, z, 32, 2.5, 0, yc + dy))
    rings += [oval(w / 2 * 0.80, ln / 2 * 0.84, 0.400, 32, 2.4, 0, yc), oval(w / 2 * 0.70, ln / 2 * 0.74, 0.34, 32, 2.2, 0, yc), oval(w / 2 * 0.30, ln / 2 * 0.36, 0.23, 32, 2, 0, yc + 0.03)]
    loft(f"{n}_bowl", rings, cer, col, root)
    loft(f"{n}_seat", [oval(w / 2 * a, ln / 2 * a, z, 32, 2.5, 0, yc) for a, z in ((0.99, 0.404), (1.0, 0.410), (1.0, 0.420), (0.99, 0.426))], cer, col, root)
    loft(f"{n}_cover", [oval(w / 2 * a, ln / 2 * a, z, 32, 2.5, 0, yc) for a, z in ((0.985, 0.430), (1.0, 0.435), (0.985, 0.446), (0.85, 0.451), (0.4, 0.453))], cer, col, root)
    for s in (-1, 1):
        tube(f"{n}_hg{s}", [(s * 0.055, y1 - 0.008, 0.430), (s * 0.095, y1 - 0.008, 0.430)], 0.010, mats["chrome"], col, root, sides=8)
    if lw >= 0.62:  # health faucet and paper holder, standard in Indian bathrooms
        x = lw / 2 - 0.05
        lathe(f"{n}_hf", [(0.018, 0), (0.018, 0.012), (0.009, 0.014)], mats["chrome"], col, root, (x, back, 0.62), 14, rot=(PI / 2, 0, 0))
        tube(f"{n}_hh", [(x, back - 0.03, 0.62), (x, back - 0.05, 0.50), (x - 0.02, back - 0.06, 0.36), (x, back - 0.05, 0.30)], 0.005, mats["chrome"], col, root)


def washbasin(root, lw, ld, mats, col):
    n = root.name
    top = 0.82
    dt = 0.018
    d = ld - 0.034
    cy = ld / 2 - d / 2
    vh = 0.42
    box(f"{n}_van", (lw - 0.01, d - dt, vh), (0, cy + dt / 2, top - 0.022 - vh / 2), mats["wood_walnut"], col, root, 0.003)
    fy = cy - d / 2 + dt / 2
    for j in range(2):
        z = top - 0.022 - vh * (0.25 + 0.5 * j)
        box(f"{n}_dr{j}", (lw - 0.014, dt, vh / 2 - 0.006), (0, fy, z), mats["wood_walnut"], col, root, 0.003, 2)
        _handle(f"{n}_h{j}", 0, fy - dt / 2, z + vh * 0.17, min(0.22, lw * 0.42), mats, col, root, False)
    slab(f"{n}_top", lw, ld - 0.002, 0.024, (0, 0.001, top - 0.010), mats["slab_white"], col, root, 26, 0.004, 44)
    box(f"{n}_vled", (lw - 0.08, 0.010, 0.006), (0, ld / 2 - 0.04, top - 0.022 - vh - 0.004), mats["cove_glow"], col, root, 0)
    # Thin-rim vessel basin with a real bowl.
    rx, ry = min(0.215, lw * 0.36), min(0.165, ld * 0.33)
    by = -ld / 2 + ry + 0.035
    z = top + 0.002
    prof = ((0.70, 0.0), (0.76, 0.006), (0.93, 0.060), (1.0, 0.118), (0.985, 0.122), (0.965, 0.118), (0.88, 0.060), (0.62, 0.022), (0.15, 0.014))
    loft(f"{n}_bowl", [oval(rx * k, ry * k, z + zz, 40, 2.6, 0, by) for k, zz in prof], mats["ceramic"], col, root)
    lathe(f"{n}_drain", [(0.022, 0), (0.021, 0.004), (0.001, 0.005)], mats["chrome"], col, root, (0, by, z + 0.014), 18)
    ty = min(ld / 2 - 0.045, by + ry + 0.040)
    lathe(f"{n}_fb", [(0.024, 0), (0.024, 0.005), (0.014, 0.010), (0.013, 0.19)], mats["chrome"], col, root, (0, ty, top), 16)
    tube(f"{n}_sp", [(0, ty, top + 0.185), (0, ty - 0.04, top + 0.205), (0, ty - ry * 0.75, top + 0.200), (0, ty - ry * 0.80, top + 0.180)], 0.0095, mats["chrome"], col, root, sides=10)
    tube(f"{n}_lv", [(0, ty, top + 0.20), (0, ty + 0.004, top + 0.225), (0, ty - 0.055, top + 0.245)], 0.005, mats["chrome"], col, root)
    # Backlit mirror.
    mw, mh = min(lw * 0.92, 0.95), 0.80
    b = ld / 2
    box(f"{n}_mled", (mw - 0.04, 0.012, mh - 0.04), (0, b - 0.010, 1.50), mats["cove_glow"], col, root, 0)
    slab(f"{n}_mir", mw, mh, 0.008, (0, b - 0.026, 1.50), mats["mirror"], col, root, 12, 0.002, 44).rotation_euler = (PI / 2, 0, 0)
    if lw >= 0.55:
        lathe(f"{n}_soap", [(0.026, 0), (0.028, 0.01), (0.027, 0.10), (0.010, 0.118), (0.008, 0.145)], mats["ceramic_sage"], col, root, (lw * 0.40, by + 0.03, top + 0.002), 16)
        if lw >= 0.75:
            decor(f"{n}_pl", "pot_plant", (-lw * 0.41, by + 0.05, top + 0.002), col, root, 0.17)


def shower(root, lw, ld, mats, col):
    n = root.name
    b = ld / 2
    box(f"{n}_tray", (lw, ld, 0.030), (0, 0, 0.015), mats["shower_base"], col, root, 0.004, 2)
    box(f"{n}_drain", (min(0.60, lw * 0.7), 0.07, 0.004), (0, b - 0.12, 0.031), mats["steel"], col, root, 0.001)
    for i in range(5):
        box(f"{n}_ds{i}", (min(0.56, lw * 0.64), 0.004, 0.002), (0, b - 0.144 + i * 0.012, 0.034), mats["appliance_black"], col, root, 0)
    # Frameless glass on polished fittings, open on one side to walk in.
    gw, gh = lw * 0.60, 2.02
    gx, gy = -lw / 2 + gw / 2, -ld / 2 + 0.012
    box(f"{n}_glass", (gw, 0.010, gh), (gx, gy, 0.032 + gh / 2), mats["shower_glass"], col, root, 0.001)
    box(f"{n}_gch", (gw, 0.018, 0.018), (gx, gy, 0.040), mats["chrome"], col, root, 0.002)
    tube(f"{n}_gbar", [(gx + gw / 2 - 0.03, gy, gh), (gx + gw / 2 - 0.03, b - 0.004, gh)], 0.0085, mats["chrome"], col, root, sides=8)
    for z in (0.35, gh - 0.30):
        box(f"{n}_cl{z}", (0.045, 0.022, 0.05), (-lw / 2 + 0.024, gy, z), mats["chrome"], col, root, 0.003, 2)
    # Rain head, riser, thermostatic bar and hand shower.
    c = mats["chrome"]
    x = min(0.0, lw / 2 - 0.25)
    tube(f"{n}_rise", [(x, b - 0.045, 1.02), (x, b - 0.045, 2.06)] + arc((x, b - 0.105, 2.06), 0.06, 0.0, PI / 2, 5)[1:] + [(x, b - 0.36, 2.12)], 0.010, c, col, root, sides=10)
    lathe(f"{n}_head", [(0.115, 0), (0.118, 0.004), (0.112, 0.010), (0.022, 0.018), (0.016, 0.040), (0.001, 0.041)], c, col, root, (x, b - 0.36, 2.075), 30)
    tube(f"{n}_bar", [(x - 0.14, b - 0.050, 1.02), (x + 0.14, b - 0.050, 1.02)], 0.020, c, col, root, sides=12)
    for s in (-1, 1):
        lathe(f"{n}_kn{s}", [(0.024, 0), (0.024, 0.032), (0.001, 0.034)], c, col, root, (x + s * 0.14, b - 0.050, 1.02), 16, rot=(0, s * PI / 2, 0))
    lathe(f"{n}_hs", [(0.010, 0), (0.012, 0.13), (0.036, 0.155), (0.036, 0.172), (0.001, 0.174)], c, col, root, (x + 0.06, b - 0.075, 1.42), 16, rot=(0.35, 0, 0))
    tube(f"{n}_hose", [(x + 0.05, b - 0.05, 1.00), (x + 0.10, b - 0.07, 0.80), (x + 0.16, b - 0.07, 0.86), (x + 0.12, b - 0.07, 1.16), (x + 0.06, b - 0.07, 1.42)], 0.005, c, col, root)
    # Corner shelf with bottles.
    sx = lw / 2 - 0.10
    box(f"{n}_sh", (0.19, 0.11, 0.010), (sx, b - 0.057, 1.18), mats["slab_white"], col, root, 0.002)
    for i, (dx, r, h, m) in enumerate(((-0.05, 0.024, 0.17, "ceramic_sage"), (0.01, 0.022, 0.14, "ceramic"), (0.06, 0.020, 0.10, "cushion_rust"))):
        lathe(f"{n}_bt{i}", [(r, 0), (r, h * 0.78), (r * 0.45, h * 0.86), (r * 0.45, h), (0.001, h)], mats[m], col, root, (sx + dx, b - 0.055, 1.185), 14)


# ---- Pooja -------------------------------------------------------------------------------
def pooja_altar(root, lw, ld, mats, col):
    n = root.name
    tk, br = mats["pooja_accent"], mats["brass"]
    # Drawers, marble platform, turned pillars, carved canopy with a shikhara of stepped mouldings.
    box(f"{n}_base", (lw, ld, 0.08), (0, 0, 0.04), tk, col, root, 0.006, 2)
    box(f"{n}_cab", (lw * 0.95, ld * 0.90, 0.62), (0, ld * 0.03, 0.39), tk, col, root, 0.004)
    fy = -ld * 0.42 - 0.009
    for s in (-1, 1):
        box(f"{n}_d{s}", (lw * 0.455, 0.018, 0.56), (s * lw * 0.235, fy, 0.39), tk, col, root, 0.003, 2, None, "z")
        for k in range(2):
            z = 0.26 + 0.27 * k
            ring = [(s * lw * 0.235 + math.cos(a) * lw * 0.13, fy - 0.010, z + math.sin(a) * 0.095) for a in [i * math.tau / 20 for i in range(20)]]
            tube(f"{n}_m{s}{k}", ring, 0.006, tk, col, root, sides=6, closed=True)
            lathe(f"{n}_r{s}{k}", [(0.030, 0), (0.022, 0.008), (0.001, 0.012)], br, col, root, (s * lw * 0.235, fy - 0.008, z), 12, rot=(PI / 2, 0, 0))
        lathe(f"{n}_k{s}", [(0.006, 0), (0.005, 0.012), (0.012, 0.020), (0.001, 0.028)], br, col, root, (s * lw * 0.035, fy - 0.009, 0.42), 12, rot=(PI / 2, 0, 0))
    slab(f"{n}_top", lw, ld, 0.030, (0, 0, 0.717), mats["table_marble"], col, root, 24, 0.007, 40)
    p = 0.732
    box(f"{n}_step", (lw * 0.62, ld * 0.36, 0.07), (0, ld * 0.24, p + 0.035), mats["table_marble"], col, root, 0.006, 2)
    # Back panel: pierced jali over a warm glow.
    by = ld / 2 - 0.030
    box(f"{n}_bk", (lw * 0.90, 0.020, 1.08), (0, ld / 2 - 0.012, p + 0.54), tk, col, root, 0.002, 1, None, "z")
    box(f"{n}_gl", (lw * 0.70, 0.006, 0.86), (0, by - 0.002, p + 0.56), mats["jali_glow"], col, root, 0)
    k = max(3, int(lw * 0.74 / 0.13))
    cell = lw * 0.74 / k
    rows = max(3, int(0.90 / cell))
    for i in range(k):
        for j in range(rows):
            cx, cz = -lw * 0.37 + (i + 0.5) * cell, p + 0.11 + (j + 0.5) * cell
            ring = [(cx + math.cos(a) * cell * 0.49, by - 0.010, cz + math.sin(a) * cell * 0.49) for a in [q * math.tau / 12 for q in range(12)]]
            tube(f"{n}_j{i}{j}", ring, 0.0055, tk, col, root, sides=4, closed=True)
            for a in (PI / 4, -PI / 4):
                c, s = math.cos(a) * cell * 0.5, math.sin(a) * cell * 0.5
                tube(f"{n}_x{i}{j}{a:.1f}", [(cx - c, by - 0.010, cz - s), (cx + c, by - 0.010, cz + s)], 0.0045, tk, col, root, sides=4)
    turned = [(0.036, 0), (0.036, 0.03), (0.024, 0.045), (0.030, 0.08), (0.020, 0.12), (0.024, 0.42), (0.022, 0.80), (0.030, 0.84), (0.020, 0.88), (0.036, 0.93), (0.036, 0.98)]
    for s in (-1, 1):
        lathe(f"{n}_pl{s}", turned, tk, col, root, (s * lw * 0.42, -ld * 0.30, p), 16)
        lathe(f"{n}_pr{s}", [(0.026, 0), (0.028, 0.008), (0.026, 0.016)], br, col, root, (s * lw * 0.42, -ld * 0.30, p + 0.835), 16)
        lathe(f"{n}_bch{s}", [(0.002, 0), (0.002, 0.10)], br, col, root, (s * lw * 0.24, -ld * 0.30, p + 0.86), 6)
        lathe(f"{n}_bell{s}", [(0.034, 0), (0.030, 0.008), (0.022, 0.035), (0.018, 0.052), (0.004, 0.060)], br, col, root, (s * lw * 0.24, -ld * 0.30, p + 0.80), 16)
    z = p + 0.98
    for i, (kx, ky, hh) in enumerate(((1.0, 1.0, 0.045), (0.94, 0.92, 0.05), (0.74, 0.76, 0.055), (0.54, 0.58, 0.055), (0.34, 0.40, 0.055), (0.18, 0.22, 0.05))):
        box(f"{n}_cn{i}", (lw * kx - 0.004, ld * ky - 0.004, hh), (0, ld * (1 - ky) * 0.10, z + hh / 2), tk, col, root, 0.010, 3)
        z += hh
    lathe(f"{n}_kal", [(0.016, 0), (0.030, 0.018), (0.026, 0.040), (0.010, 0.052), (0.014, 0.066), (0.001, 0.090)], br, col, root, (0, 0.01, z), 16)
    # Lamp, bowl and flowers in front of the deity step (left free for the family's own idol).
    decor(f"{n}_diya", "diya", (0, -ld * 0.14, p), col, root, 0.11)
    for s in (-1, 1):
        lathe(f"{n}_dy{s}", [(0.018, 0), (0.030, 0.010), (0.036, 0.022), (0.033, 0.022), (0.001, 0.012)], br, col, root, (s * lw * 0.24, -ld * 0.12, p), 16)
        lathe(f"{n}_fl{s}", [(0.001, 0), (0.0055, 0.010), (0.001, 0.028)], mats["lamp_glow"], col, root, (s * lw * 0.24, -ld * 0.12, p + 0.016), 8)


def add_curtains(prefix, w, h_top, drop, mats, col, parent, seed=0, reach=(9.0, 9.0)):
    """Rod, sheer and gathered side drapes in a local frame: X along the window, room at -Y.

    `reach` is the free wall on the -X and +X side of the window's centre.
    """
    ends = {s: max(w / 2, min(w / 2 + 0.25, r - 0.07)) for s, r in ((-1, reach[0]), (1, reach[1]))}
    tube(f"{prefix}_rod", [(-ends[-1], 0, h_top), (ends[1], 0, h_top)], 0.012, mats["brass"], col, parent, sides=10)
    for s in (-1, 1):
        lathe(f"{prefix}_fin{s}", [(0.012, 0), (0.022, 0.012), (0.018, 0.032), (0.001, 0.040)], mats["brass"], col, parent, (s * ends[s], 0, h_top), 12, rot=(0, s * PI / 2, 0))
        tube(f"{prefix}_brk{s}", [(s * (ends[s] - 0.05), 0.075, h_top), (s * (ends[s] - 0.05), 0, h_top)], 0.007, mats["brass"], col, parent)
        cw = min(0.46, w * 0.27 + 0.12)
        x = s * (ends[s] - 0.03 - cw / 2)
        curtain(f"{prefix}_cur{1 if s > 0 else 0}", cw, drop, max(4, int(cw / 0.075)), 0.034, mats["curtain"], col, parent, (x, -0.004, h_top - 0.014), None, seed + s, 0.0)
    curtain(f"{prefix}_shr_cur2", w + 0.10, drop - 0.02, max(8, int(w / 0.095)), 0.014, mats["curtain_sheer"], col, parent, (0, 0.040, h_top - 0.014), None, seed + 5)
