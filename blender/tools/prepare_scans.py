"""
prepare_scans.py — one-off developer tool (never runs for a customer).

Turns 1K CC0 scans from polyhaven.com into the small, tint-ready JPEG sets the house
uses (assets/textures/hd/<name>_{albedo,rough,normal}.jpg) and draws the polished
marble / quartz slabs that have no scan.

  blender -b --factory-startup -P blender/tools/prepare_scans.py -- <scan_dir> <out_dir>
"""
import os
import sys

import bpy
import numpy as np

SRC, OUT = sys.argv[-2], sys.argv[-1]
os.makedirs(OUT, exist_ok=True)


def load(path, size, linear):
    img = bpy.data.images.load(path)
    img.colorspace_settings.name = "Non-Color"
    if img.size[0] != size:
        img.scale(size, size)
    a = np.empty(size * size * 4, np.float32)
    img.pixels.foreach_get(a)
    bpy.data.images.remove(img)
    return a.reshape(size, size, 4)[..., :3]


def save(name, kind, arr, quality=84):
    if arr.ndim == 2:
        arr = np.repeat(arr[..., None], 3, 2)
    h, w = arr.shape[:2]
    img = bpy.data.images.new("o", w, h)
    img.colorspace_settings.name = "Non-Color"
    px = np.ones((h, w, 4), np.float32)
    px[..., :3] = np.clip(arr, 0, 1)
    img.pixels.foreach_set(px.ravel())
    img.file_format = "JPEG"
    img.save(filepath=os.path.join(OUT, f"{name}_{kind}.jpg"), quality=quality)
    bpy.data.images.remove(img)


def lum(a):
    return a @ np.array([0.2126, 0.7152, 0.0722], np.float32)


# name: (scan, size, mode, args, roughness target mean, roughness spread, rotate)
FABRIC, COLOUR = "fabric", "colour"
SETS = {
    "walnut": ("walnut_veneer_02", 1024, COLOUR, ((0.66, 0.54, 0.45), 1.28, 0.80), 0.34, 0.6, False),
    "teak": ("teak_veneer", 1024, COLOUR, ((0.86, 0.72, 0.60), 1.15, 0.78), 0.34, 0.6, False),
    "oak": ("oak_veneer_01", 1024, COLOUR, ((1.12, 1.10, 1.06), 0.92, 0.80), 0.42, 0.6, True),
    "plank_floor": ("laminate_floor_02", 1024, COLOUR, ((1.02, 0.94, 0.86), 1.05, 1.0), 0.36, 0.7, False),
    "limestone": ("marble_01", 1024, COLOUR, ((1.04, 1.03, 1.10), 0.80, 0.55), 0.62, 0.6, False),
    "stone_wall": ("stone_tile_wall", 1024, COLOUR, ((0.86, 0.80, 0.73), 1.35, 1.0), 0.80, 0.8, False),
    "cladding": ("exterior_wall_cladding", 512, COLOUR, ((1.0, 0.98, 0.95), 1.0, 0.8), 0.60, 0.6, False),
    "paver": ("concrete_pavement", 1024, COLOUR, ((1.18, 1.17, 1.16), 0.85, 0.7), 0.82, 0.7, False),
    "plaster": ("painted_plaster_wall", 512, FABRIC, (0.955, 0.30), 0.86, 0.5, False),
    "linen": ("rough_linen", 512, FABRIC, (0.86, 1.5), 0.92, 0.4, False),
    "wool": ("poly_wool_herringbone", 512, FABRIC, (0.80, 1.3), 0.94, 0.4, False),
    "velvet": ("velour_velvet", 512, FABRIC, (0.86, 1.2), 0.82, 0.6, False),
    "satin": ("crepe_satin", 512, FABRIC, (0.90, 1.2), 0.58, 0.6, False),
    "cotton": ("cotton_jersey", 512, FABRIC, (0.92, 1.0), 0.93, 0.4, False),
    "rug": ("curly_teddy_natural", 512, FABRIC, (0.84, 1.1), 0.97, 0.3, False),
    "leather": ("fabric_leather_01", 512, FABRIC, (0.80, 0.8), 0.46, 0.8, False),
}

for name, (scan, size, mode, args, r_mean, r_spread, rot) in SETS.items():
    alb = load(f"{SRC}/{scan}_diff.jpg", size, False)
    rgh = lum(load(f"{SRC}/{scan}_rough.jpg", size, True))
    nor = load(f"{SRC}/{scan}_nor.jpg", size, True)
    if name == "leather":  # keep the plain hide, leave the stitched seam out
        w = size // 2
        def mirror(a):
            half = a[:, size - w:]
            return np.concatenate([half, half[:, ::-1]], 1)
        n2 = nor[:, size - w:]
        flip = n2[:, ::-1].copy()
        flip[..., 0] = 1.0 - flip[..., 0]
        alb, rgh, nor = mirror(alb), mirror(rgh), np.concatenate([n2, flip], 1)
    if mode == FABRIC:
        mean, contrast = args
        g = lum(alb)
        # Flatten broad shading so a tiled cloth never shows blotches.
        k = size // 8
        low = np.fft.irfft2(np.fft.rfft2(g) * np.exp(-((np.fft.fftfreq(size)[:, None] * k) ** 2 + (np.fft.rfftfreq(size)[None] * k) ** 2) * 2.0), s=g.shape)
        g = g / np.maximum(low, 0.05)
        alb = np.repeat((mean * (1 + (g - g.mean()) * contrast))[..., None], 3, 2)
    else:
        gain, gamma, sat = args
        grey = lum(alb)[..., None]
        alb = np.clip(grey + (alb - grey) * sat, 0, 1) ** gamma * np.array(gain, np.float32)
    rgh = np.clip(r_mean + (rgh - rgh.mean()) * r_spread, 0.12, 1.0)
    if rot:  # grain always runs along U
        alb, rgh, nor = np.rot90(alb), np.rot90(rgh), np.rot90(nor)
        nor = np.stack([1.0 - nor[..., 1], nor[..., 0], nor[..., 2]], -1)
    save(name, "albedo", alb, 84)
    save(name, "rough", rgh, 78)
    save(name, "normal", nor, 84)
    print("SET", name, [round(float(x), 2) for x in alb.reshape(-1, 3).mean(0)], round(float(rgh.mean()), 2), flush=True)


# ---- Polished stone slabs -------------------------------------------------------------
def fbm(size, seed, octaves, base, gain=0.5):
    rng = np.random.default_rng(seed)
    fy, fx = np.fft.fftfreq(size)[:, None] * size, np.fft.rfftfreq(size)[None] * size
    out = np.zeros((size, size), np.float32)
    for o in range(octaves):
        f0 = base * 2 ** o
        band = np.exp(-((np.hypot(fx, fy) - f0) / (f0 * 0.55)) ** 2)
        n = np.fft.irfft2(np.fft.rfft2(rng.standard_normal((size, size))) * band, s=(size, size))
        out += (gain ** o) * (n / n.std()).astype(np.float32)
    return out / out.std()


def sample(a, u, v):
    n = a.shape[0]
    x, y = (u % 1.0) * n, (v % 1.0) * n
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = x - x0, y - y0
    x0, y0, x1, y1 = x0 % n, y0 % n, (x0 + 1) % n, (y0 + 1) % n
    return (a[y0, x0] * (1 - fx) + a[y0, x1] * fx) * (1 - fy) + (a[y1, x0] * (1 - fx) + a[y1, x1] * fx) * fy


def normal_from(h, strength):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * strength
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * strength
    n = np.stack([-dx, -dy, np.ones_like(h)], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True) * 0.5 + 0.5


def marble(name, tiles, base, cloud_col, veins, grout_col, rough):
    n = 1024
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32) / n
    ti = (np.floor(xx * tiles) + 7 * np.floor(yy * tiles)).astype(int) if tiles else np.zeros((n, n), int)
    rng = np.random.default_rng(5)
    off = rng.random((64, 2))
    # Each slab is cut from a different place in the block.
    u, v = xx + off[ti % 64, 0] * (tiles > 0), yy + off[ti % 64, 1] * (tiles > 0)
    wx, wy = fbm(n, 1, 4, 2) * 0.05, fbm(n, 2, 4, 2) * 0.05
    su, sv = u + sample(wx, u, v), v + sample(wy, u, v)
    cloud = sample(fbm(n, 3, 5, 2, 0.6), su, sv)
    col = np.array(base, np.float32) + (np.array(cloud_col, np.float32) - np.array(base, np.float32)) * np.clip(0.5 + cloud * 0.22, 0, 1)[..., None]
    for seed, freq, width, strength, vc in veins:
        f = sample(fbm(n, seed, 4, freq, 0.45), su * 1.0 + 0.35 * sv, sv)
        g = np.clip(0.5 + 0.35 * sample(fbm(n, seed + 50, 3, 2), u, v), 0, 1)  # veins fade in and out
        ridge = np.exp(-(np.abs(f) / width) ** 1.1) * g * strength
        col = col + (np.array(vc, np.float32) - col) * np.clip(ridge, 0, 1)[..., None]
    r = np.full((n, n), rough, np.float32) + 0.03 * cloud.clip(-1, 1)
    h = np.ones((n, n), np.float32)
    if tiles:
        gx, gy = (xx * tiles) % 1, (yy * tiles) % 1
        d = np.minimum(np.minimum(gx, 1 - gx), np.minimum(gy, 1 - gy)) * n / tiles
        grout = np.clip(1.9 - d, 0, 1)
        col = col * (1 - grout[..., None]) + np.array(grout_col, np.float32) * grout[..., None]
        r = r * (1 - grout) + 0.7 * grout
        h = 1 - 0.8 * grout
        tone = (rng.random(64) - 0.5) * 0.025
        col = col * (1 + tone[ti % 64])[..., None]
    save(name, "albedo", col, 88)
    save(name, "rough", np.clip(r, 0.05, 1), 80)
    save(name, "normal", normal_from(h, 1.2), 86)
    print("SET", name, flush=True)


marble("statuario", 2, (0.90, 0.885, 0.86), (0.83, 0.81, 0.78),
       [(11, 2, 0.10, 0.55, (0.60, 0.57, 0.53)), (12, 4, 0.05, 0.40, (0.68, 0.60, 0.48)), (13, 7, 0.035, 0.25, (0.62, 0.60, 0.58))],
       (0.74, 0.72, 0.69), 0.13)
marble("slab_white", 0, (0.93, 0.92, 0.905), (0.87, 0.86, 0.845),
       [(21, 2, 0.08, 0.50, (0.62, 0.60, 0.58)), (22, 5, 0.04, 0.30, (0.70, 0.64, 0.55))], None, 0.12)
marble("slab_dark", 0, (0.075, 0.073, 0.072), (0.13, 0.125, 0.12),
       [(31, 2, 0.05, 0.55, (0.62, 0.57, 0.49)), (32, 5, 0.03, 0.30, (0.45, 0.42, 0.38))], None, 0.12)
marble("bath_slab", 2, (0.74, 0.71, 0.67), (0.66, 0.63, 0.59),
       [(41, 2, 0.09, 0.35, (0.83, 0.81, 0.77)), (42, 5, 0.04, 0.25, (0.54, 0.50, 0.46))], (0.60, 0.57, 0.53), 0.22)
print("DONE", flush=True)
