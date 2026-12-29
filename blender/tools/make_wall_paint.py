"""
make_wall_paint.py — one-off developer tool (never runs for a customer).

Draws the two painted-plaster wall finishes (assets/textures/hd/wall_{paint,render}_*.jpg):
  wall_paint   indoor emulsion: a roller's fine stipple over hand-trowelled plaster
  wall_render  outdoor paint over sand-faced cement plaster
One sheet covers about 2.5 m of wall. The tone stays near white so each material's tint sets the colour.

  blender -b --factory-startup -P blender/tools/make_wall_paint.py -- <out_dir>
"""
import os
import sys

import bpy
import numpy as np

OUT = sys.argv[-1]
N = 1024
FREQ = np.hypot(np.fft.fftfreq(N)[:, None] * N, np.fft.rfftfreq(N)[None] * N)


def band(seed, f0, width=0.5):
    """Seamless noise with about `f0` waves across the sheet; mean 0, deviation 1."""
    noise = np.random.default_rng(seed).standard_normal((N, N))
    h = np.fft.irfft2(np.fft.rfft2(noise) * np.exp(-((FREQ - f0) / (f0 * width)) ** 2) * (FREQ > 0), s=(N, N))
    return h / h.std()


def slopes(h, rms):
    """Surface tilt of `h`, scaled so its typical slope is `rms`."""
    dx, dy = np.roll(h, -1, 1) - np.roll(h, 1, 1), np.roll(h, -1, 0) - np.roll(h, 1, 0)
    k = rms / np.sqrt((dx ** 2 + dy ** 2).mean())
    return dx * k, dy * k


def save(name, kind, arr, quality):
    if arr.ndim == 2:
        arr = np.repeat(arr[..., None], 3, 2)
    img = bpy.data.images.new("o", N, N)
    img.colorspace_settings.name = "Non-Color"
    px = np.ones((N, N, 4), np.float32)
    px[..., :3] = np.clip(arr, 0, 1)
    img.pixels.foreach_set(px.ravel())
    img.file_format = "JPEG"
    img.save(filepath=os.path.join(OUT, f"{name}_{kind}.jpg"), quality=quality)
    bpy.data.images.remove(img)


def finish(name, seed, grain_waves, grain_slope, trowel_waves, trowel_slope, tone, tone_var, rough, rough_var):
    grain = 0.7 * band(seed, grain_waves) + 0.5 * band(seed + 1, grain_waves * 0.5)
    trowel = 0.8 * band(seed + 2, trowel_waves, 0.7) + 0.4 * band(seed + 3, trowel_waves * 2.4, 0.6)
    gx, gy = slopes(grain, grain_slope)
    tx, ty = slopes(trowel, trowel_slope)
    n = np.stack([-(gx + tx), -(gy + ty), np.ones((N, N))], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    # Low spots hold a little shade; the paint itself varies very slightly from pass to pass.
    shade = np.clip(-grain, 0, 2.5) * 0.35 * tone_var
    save(name, "albedo", tone * (1 + np.clip(band(seed + 4, 4, 0.8), -2, 2) * tone_var - shade), 86)
    save(name, "rough", rough + np.clip(0.6 * trowel + 0.4 * grain, -2, 2) * rough_var, 78)
    save(name, "normal", n * 0.5 + 0.5, 86)
    print("SET", name, flush=True)


finish("wall_paint", 301, 230, 0.034, 5, 0.007, 0.957, 0.007, 0.80, 0.03)
finish("wall_render", 401, 220, 0.085, 6, 0.016, 0.950, 0.010, 0.88, 0.03)
