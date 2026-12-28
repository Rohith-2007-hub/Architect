"""One-off tool: paints the three framed prints (assets/textures/hd/art_*_albedo.jpg).

Run:  blender -b --factory-startup -P blender/tools/make_wall_art.py -- <hd texture folder>
"""
import sys

import bpy
import numpy as np

OUT = sys.argv[-1]
W, H = 384, 576
rng = np.random.default_rng(7)
y, x = np.mgrid[0:H, 0:W].astype(np.float32)
u, v = (x + 0.5) / W, (y + 0.5) / H  # v runs up
PAPER, CLAY, SAGE, GOLD, INK, SAND = [np.array(c, np.float32) / 255 for c in (
    (239, 231, 216), (178, 92, 62), (122, 138, 112), (200, 155, 84), (52, 62, 66), (221, 200, 170))]


def grain():
    g = rng.normal(0, 1, (H, W)).astype(np.float32)
    for _ in range(2):
        g = (g + np.roll(g, 1, 0) + np.roll(g, 1, 1) + np.roll(g, -1, 0)) / 4
    return g


def paint(img, mask, col, strength=0.94):
    tone = 1 + 0.10 * grain()
    m = np.clip(mask, 0, 1)[..., None] * strength
    return img * (1 - m) + col * tone[..., None] * m


def edge(d):  # signed distance in v units -> soft mask
    return np.clip(-d * H / 1.6 + 0.5, 0, 1)


def arch(cx, half, top, base=0.0):
    px = (u - cx) * W / H
    body = np.maximum(np.abs(px) - half, np.maximum(v - top, base - v))
    head = np.hypot(px, v - top) - half
    return np.minimum(body, np.where(v > top, head, 9))


def disc(cx, cy, r):
    return np.hypot((u - cx) * W / H, v - cy) - r


def save(i, img):
    frame = np.minimum(np.minimum(u * W / H, (1 - u) * W / H), np.minimum(v, 1 - v))
    img = np.where((frame < 0.07)[..., None], np.float32([0.945, 0.935, 0.915]), img)  # mount board
    img = np.where(((frame > 0.066) & (frame < 0.07))[..., None], img * 0.86, img)
    im = bpy.data.images.new(f"a{i}", W, H)
    im.pixels.foreach_set(np.dstack([np.clip(img, 0, 1), np.ones((H, W), np.float32)]).astype(np.float32).ravel())
    im.filepath_raw, im.file_format = f"{OUT}/art_{i}_albedo.jpg", "JPEG"
    im.save(quality=88)


base = PAPER * (1 + 0.03 * grain())[..., None]
# Nested temple arches under a sun
a = paint(base, edge(disc(0.62, 0.74, 0.115)), GOLD)
for h, top, c in ((0.235, 0.46, CLAY), (0.175, 0.42, SAND), (0.12, 0.38, SAGE), (0.065, 0.33, INK)):
    a = paint(a, edge(arch(0.5, h, top, 0.12)), c)
save(0, a)
# Layered hills
b = paint(base, edge(disc(0.36, 0.70, 0.10)), CLAY)
for k, (c, lift) in enumerate(((SAND, 0.56), (GOLD, 0.46), (SAGE, 0.35), (INK, 0.22))):
    ridge = lift + 0.055 * np.sin(u * (5 + k * 1.7) + k * 1.9) + 0.025 * np.sin(u * 11 + k)
    b = paint(b, edge(v - ridge), c, 0.9)
save(1, b)
# Lotus in line and wash
c = paint(base, edge(disc(0.5, 0.52, 0.25)), SAND, 0.8)
px, py = (u - 0.5) * W / H, v - 0.36
for ang, col, ln in ((-1.05, SAGE, 0.24), (1.05, SAGE, 0.24), (-0.62, CLAY, 0.29), (0.62, CLAY, 0.29), (-0.25, GOLD, 0.32), (0.25, GOLD, 0.32), (0.0, CLAY, 0.34)):
    s, t = px * np.cos(ang) - py * np.sin(ang), px * np.sin(ang) + py * np.cos(ang)
    q = np.clip(t / ln, 0, 1)
    d = np.where((t > 0) & (t < ln), np.abs(s) - 0.052 * np.sin(np.pi * q ** 0.8), 1)
    c = paint(c, edge(d), col, 0.82)
    c = paint(c, edge(np.abs(d) - 0.0016), INK, 0.7)
c = paint(c, edge(np.maximum(np.abs(px) - 0.003, np.maximum(v - 0.36, 0.14 - v))), INK, 0.8)
save(2, c)
