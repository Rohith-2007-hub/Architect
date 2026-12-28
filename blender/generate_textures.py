"""
generate_textures.py — generates clean, seamless architectural PBR texture PNGs
(Albedo, Roughness, and Tangent-Space Normal maps) using only numpy + stdlib zlib/struct
so zero third-party Python packages are required inside Blender's bundled Python.

v2 overhaul:
  - Eliminates harsh "graph paper" dark/thick tile borders in favor of hairline,
    anti-aliased, tone-on-tone grout with organic per-tile color/warmth drift.
  - Replaces wavy sine-stripe wood grain with stretched anisotropic fiber noise
    and subtle domain-warped cathedral arcs.
  - Uses gentle, physically calibrated normal maps and anti-slip matte-to-satin
    roughness ranges (no plastic sheen or distance moire).
  - Writes a `.version` marker so stale v1 textures regenerate automatically.
"""

import os
import struct
import zlib
import numpy as np

TEXTURE_VERSION = "v2.3"


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def write_png(path: str, arr: np.ndarray) -> None:
    """Write uint8 RGB (H,W,3) or L (H,W) array to PNG without Pillow."""
    arr = np.asarray(arr, dtype=np.uint8)
    if arr.ndim == 2:
        h, w = arr.shape
        color_type = 0
        raw = b"".join(b"\x00" + arr[y].tobytes() for y in range(h))
    else:
        h, w, c = arr.shape
        color_type = 2 if c == 3 else 6
        raw = b"".join(b"\x00" + arr[y].tobytes() for y in range(h))

    ihdr = struct.pack(">IIBBBBB", w, h, 8, color_type, 0, 0, 0)
    idat = zlib.compress(raw, level=6)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(_png_chunk(b"IHDR", ihdr))
        f.write(_png_chunk(b"IDAT", idat))
        f.write(_png_chunk(b"IEND", b""))


def _smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / max(edge1 - edge0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _tileable_fbm(
    size: int,
    seed: int,
    octaves: int = 4,
    base_fx: int = 4,
    base_fy: int = 4,
    persistence: float = 0.5,
) -> np.ndarray:
    """Generate smooth seamless tileable [0..1] anisotropic fractal value noise."""
    rng = np.random.default_rng(seed)
    acc = np.zeros((size, size), dtype=np.float32)
    amp = 1.0
    norm = 0.0
    idx = np.arange(size, dtype=np.float32)
    for o in range(octaves):
        fx_cnt = max(2, int(base_fx * (2 ** o)))
        fy_cnt = max(2, int(base_fy * (2 ** o)))
        # Clamp grid resolution so ultra-high octaves never exceed texture resolution
        fx_cnt = min(fx_cnt, size // 2 if size >= 8 else 2)
        fy_cnt = min(fy_cnt, size // 2 if size >= 8 else 2)
        grid = rng.standard_normal((fy_cnt, fx_cnt)).astype(np.float32)
        ys = idx * (fy_cnt / size)
        xs = idx * (fx_cnt / size)
        y0 = np.floor(ys).astype(np.int32) % fy_cnt
        x0 = np.floor(xs).astype(np.int32) % fx_cnt
        y1 = (y0 + 1) % fy_cnt
        x1 = (x0 + 1) % fx_cnt
        fy = ys - np.floor(ys)
        fx = xs - np.floor(xs)
        fy = (fy * fy * (3.0 - 2.0 * fy))[:, None]
        fx = (fx * fx * (3.0 - 2.0 * fx))[None, :]
        v00 = grid[np.ix_(y0, x0)]
        v01 = grid[np.ix_(y0, x1)]
        v10 = grid[np.ix_(y1, x0)]
        v11 = grid[np.ix_(y1, x1)]
        layer = (v00 * (1.0 - fx) + v01 * fx) * (1.0 - fy) + (v10 * (1.0 - fx) + v11 * fx) * fy
        acc += layer * amp
        norm += amp
        amp *= persistence
    acc /= max(norm, 1e-6)
    acc = (acc - acc.min()) / max(acc.max() - acc.min(), 1e-6)
    return acc


def _sample_periodic(field: np.ndarray, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Periodic bilinear sample of `field` at normalized UV coords in [0..1)."""
    h, w = field.shape
    xs = (u % 1.0) * w
    ys = (v % 1.0) * h
    x0 = np.floor(xs).astype(np.int32) % w
    y0 = np.floor(ys).astype(np.int32) % h
    x1 = (x0 + 1) % w
    y1 = (y0 + 1) % h
    fx = xs - np.floor(xs)
    fy = ys - np.floor(ys)
    return (
        field[y0, x0] * (1.0 - fx) * (1.0 - fy)
        + field[y0, x1] * fx * (1.0 - fy)
        + field[y1, x0] * (1.0 - fx) * fy
        + field[y1, x1] * fx * fy
    )


def _soft_joint(dist_to_edge: np.ndarray, inner: float, outer: float) -> np.ndarray:
    """Return anti-aliased joint mask: 1.0 at centerline (dist=0), 0.0 past `outer`."""
    return 1.0 - _smoothstep(inner, outer, dist_to_edge)


def _tile_hash(ix: np.ndarray, iy: np.ndarray, seed: int) -> np.ndarray:
    """Deterministic periodic per-tile value in [0..1]."""
    h = (ix.astype(np.int64) * 374761393 + iy.astype(np.int64) * 668265263 + seed * 1442695041) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    h = h ^ (h >> 16)
    return (h.astype(np.float32) / 4294967295.0)


def _height_to_normal(height: np.ndarray, strength: float = 1.0) -> np.ndarray:
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * strength
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * strength
    nx = -dx
    ny = dy
    nz = np.ones_like(height)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    rgb = np.stack([(nx * inv_len * 0.5 + 0.5), (ny * inv_len * 0.5 + 0.5), (nz * inv_len * 0.5 + 0.5)], axis=-1)
    return np.clip(rgb * 255.0, 0, 255).astype(np.uint8)


def _save_pbr(out_dir: str, name: str, albedo: np.ndarray, roughness: np.ndarray, height: np.ndarray, n_strength: float = 1.0):
    write_png(os.path.join(out_dir, f"{name}_albedo.png"), np.clip(albedo, 0, 255).astype(np.uint8))
    write_png(os.path.join(out_dir, f"{name}_rough.png"), np.clip(roughness * 255.0, 0, 255).astype(np.uint8))
    write_png(os.path.join(out_dir, f"{name}_normal.png"), _height_to_normal(height, n_strength))


def ensure_textures(out_dir: str, size: int = 512) -> dict:
    """Create missing or outdated PBR texture PNG sets and return a dictionary of paths."""
    os.makedirs(out_dir, exist_ok=True)
    names = [
        "ext_stucco",
        "int_plaster",
        "marble_tile",
        "wood_floor",
        "bath_tile",
        "kitchen_tile",
        "terrace_tile",
        "roof_tile",
        "paving_stone",
        "granite_dark",
        "granite_grey",
        "teak_wood",
        "oak_wood",
        "lawn_grass",
        "asphalt_road",
        "fabric_weave",
        "bark_wood",
        "ledge_stone",
        "metro_tile",
    ]
    version_path = os.path.join(out_dir, ".version")
    cur_ver = ""
    if os.path.exists(version_path):
        try:
            with open(version_path, "r", encoding="utf-8") as vf:
                cur_ver = vf.read().strip()
        except OSError:
            cur_ver = ""

    all_exist = (cur_ver == TEXTURE_VERSION) and all(
        os.path.exists(os.path.join(out_dir, f"{n}_albedo.png"))
        and os.path.exists(os.path.join(out_dir, f"{n}_rough.png"))
        and os.path.exists(os.path.join(out_dir, f"{n}_normal.png"))
        for n in names
    )
    if not all_exist:
        yy, xx = np.mgrid[0:size, 0:size].astype(np.float32) / size
        rng = np.random.default_rng(2026)

        # 1. Warm limestone/alabaster exterior stucco (subtle trowel sweeps + fine mineral sand)
        st_broad = _tileable_fbm(size, 11, 4, base_fx=3, base_fy=3, persistence=0.55)
        st_trowel = _tileable_fbm(size, 13, 4, base_fx=6, base_fy=4, persistence=0.5)
        st_sand = _tileable_fbm(size, 17, 5, base_fx=16, base_fy=16, persistence=0.6)
        st_h = 0.45 * st_broad + 0.35 * st_trowel + 0.20 * st_sand
        st_base = np.array([228, 221, 208], dtype=np.float32)[None, None, :]
        st_warm = np.array([220, 211, 196], dtype=np.float32)[None, None, :]
        st_alb = st_base * (1.0 - 0.55 * st_broad[..., None]) + st_warm * (0.55 * st_broad[..., None])
        st_alb *= (0.955 + 0.075 * st_h[..., None])
        st_rough = np.clip(0.84 + 0.10 * (1.0 - st_trowel) + 0.03 * st_sand, 0.80, 0.96)
        _save_pbr(out_dir, "ext_stucco", st_alb, st_rough, st_h, 1.35)

        # 2. Calm warm ivory interior matte plaster (delicate roller stipple, zero noise blobs)
        pl_broad = _tileable_fbm(size, 21, 3, base_fx=3, base_fy=3, persistence=0.5)
        pl_fine = _tileable_fbm(size, 23, 4, base_fx=16, base_fy=16, persistence=0.55)
        pl_h = 0.6 * pl_broad + 0.4 * pl_fine
        pl_alb = np.array([243, 239, 232], dtype=np.float32)[None, None, :] * (0.972 + 0.042 * pl_h[..., None])
        pl_rough = np.clip(0.89 + 0.06 * pl_broad, 0.86, 0.96)
        _save_pbr(out_dir, "int_plaster", pl_alb, pl_rough, pl_h, 0.50)

        # 3. Large-format honed Italian crema marble slabs (2x2 per sheet, hairline tone-on-tone grout)
        m_wx = _tileable_fbm(size, 31, 4, base_fx=3, base_fy=3) - 0.5
        m_wy = _tileable_fbm(size, 33, 4, base_fx=3, base_fy=3) - 0.5
        m_cloud = _sample_periodic(_tileable_fbm(size, 35, 5, base_fx=2, base_fy=2), xx + 0.14 * m_wx, yy + 0.14 * m_wy)
        m_vein_src = _sample_periodic(_tileable_fbm(size, 37, 5, base_fx=3, base_fy=2), xx + 0.22 * m_wx, yy + 0.18 * m_wy)
        m_vein2_src = _sample_periodic(_tileable_fbm(size, 39, 5, base_fx=5, base_fy=3), xx - 0.16 * m_wy, yy + 0.20 * m_wx)
        # Organic wispy ridge veins (no repetitive diagonal stripes!)
        vein1 = np.power(np.clip(1.0 - np.abs(m_vein_src - 0.50) * 14.0, 0.0, 1.0), 2.4)
        vein2 = np.power(np.clip(1.0 - np.abs(m_vein2_src - 0.44) * 20.0, 0.0, 1.0), 2.8) * 0.55
        mx_i = np.floor(xx * 2.0).astype(np.int32)
        my_i = np.floor(yy * 2.0).astype(np.int32)
        m_drift = _tile_hash(mx_i, my_i, 301) - 0.5
        m_warmth = _tile_hash(mx_i, my_i, 302) - 0.5
        # Soft per-slab shift so adjacent slabs read as natural quarried stone
        gx = np.minimum((xx * 2.0) % 1.0, 1.0 - ((xx * 2.0) % 1.0))
        gy = np.minimum((yy * 2.0) % 1.0, 1.0 - ((yy * 2.0) % 1.0))
        m_grout = _soft_joint(np.minimum(gx, gy), 0.0018, 0.0052)
        m_base = np.array([235, 230, 221], dtype=np.float32)[None, None, :]
        m_alb = m_base * (0.96 + 0.055 * m_cloud[..., None] + 0.030 * m_drift[..., None])
        m_alb[..., 0] += 3.0 * m_warmth
        m_alb[..., 2] -= 3.0 * m_warmth
        vein_col = np.array([196, 188, 176], dtype=np.float32)[None, None, :]
        vein_col2 = np.array([208, 200, 188], dtype=np.float32)[None, None, :]
        m_alb = m_alb * (1.0 - 0.38 * vein1[..., None]) + vein_col * (0.38 * vein1[..., None])
        m_alb = m_alb * (1.0 - 0.25 * vein2[..., None]) + vein_col2 * (0.25 * vein2[..., None])
        # Tone-on-tone hairline grout (only ~18 RGB delta, zero graph-paper look!)
        m_grout_col = np.array([217, 211, 201], dtype=np.float32)[None, None, :]
        m_alb = m_alb * (1.0 - m_grout[..., None]) + m_grout_col * m_grout[..., None]
        m_h = 0.85 + 0.025 * m_cloud - 0.010 * vein1 - 0.028 * m_grout
        m_rough = np.clip(0.22 + 0.08 * (1.0 - m_cloud) + 0.06 * vein1 + 0.38 * m_grout, 0.18, 0.68)
        _save_pbr(out_dir, "marble_tile", m_alb, m_rough, m_h, 0.55)

        # 4. Engineered warm matte European oak planks (8 staggered rows x 2 cols, fine anisotropic fibers)
        n_rows, n_cols = 8, 2
        row = np.floor(yy * n_rows).astype(np.int32)
        row_v = (yy * n_rows) % 1.0
        row_shift = _tile_hash(np.zeros_like(row), row, 405) * 0.72 + 0.14
        col_coord = xx * n_cols + row_shift
        col = np.floor(col_coord).astype(np.int32) % n_cols
        col_v = col_coord % 1.0
        # Offset UV per plank so neighboring planks sample different grain regions!
        plank_ox = _tile_hash(col, row, 411)
        plank_oy = _tile_hash(col, row, 412)
        w_raw_fib = _tileable_fbm(size, 41, 5, base_fx=2, base_fy=24, persistence=0.58)
        w_raw_pore = _tileable_fbm(size, 43, 4, base_fx=8, base_fy=64, persistence=0.55)
        w_warp = _tileable_fbm(size, 47, 3, base_fx=2, base_fy=6, persistence=0.5) - 0.5
        wu = xx + plank_ox + 0.05 * w_warp
        wv = yy + plank_oy + 0.018 * np.sin((xx + plank_ox) * np.pi * 2.0) * 0.5 + 0.014 * w_warp
        fib = _sample_periodic(w_raw_fib, wu, wv)
        pore = _sample_periodic(w_raw_pore, wu * 1.5, wv)
        # Hairline beveled plank seams (soft, low contrast)
        row_seam = _soft_joint(np.minimum(row_v, 1.0 - row_v), 0.004, 0.016)
        col_seam = _soft_joint(np.minimum(col_v, 1.0 - col_v), 0.0018, 0.0065)
        seam = np.maximum(row_seam, col_seam)
        p_tone = _tile_hash(col, row, 421) - 0.5
        p_warm = _tile_hash(col, row, 422) - 0.5
        oak_base = np.array([178, 142, 104], dtype=np.float32)[None, None, :]
        oak_dark = np.array([138, 104, 72], dtype=np.float32)[None, None, :]
        g_mix = np.clip(0.55 * fib + 0.45 * (1.0 - pore), 0.0, 1.0)
        w_alb = oak_base * (1.0 - 0.42 * g_mix[..., None]) + oak_dark * (0.42 * g_mix[..., None])
        w_alb *= (0.98 + 0.14 * p_tone[..., None])
        w_alb[..., 0] += 7.0 * p_warm
        w_alb[..., 2] -= 5.0 * p_warm
        seam_col = np.array([132, 102, 74], dtype=np.float32)[None, None, :]
        w_alb = w_alb * (1.0 - 0.72 * seam[..., None]) + seam_col * (0.72 * seam[..., None])
        w_h = 0.80 + 0.05 * fib - 0.03 * pore - 0.055 * seam
        w_rough = np.clip(0.50 + 0.12 * pore + 0.05 * (1.0 - fib) + 0.22 * seam, 0.44, 0.82)
        _save_pbr(out_dir, "wood_floor", w_alb, w_rough, w_h, 0.85)

        # 5. Calm spa honed light limestone/greige bathroom tiles (2x2 per sheet, anti-slip matte)
        b_n1 = _tileable_fbm(size, 51, 4, base_fx=4, base_fy=4)
        b_n2 = _tileable_fbm(size, 53, 5, base_fx=14, base_fy=14, persistence=0.6)
        b_speck = (rng.random((size, size), dtype=np.float32) > 0.985).astype(np.float32) * 0.12
        bi_x = np.floor(xx * 2.0).astype(np.int32)
        bi_y = np.floor(yy * 2.0).astype(np.int32)
        b_drift = _tile_hash(bi_x, bi_y, 501) - 0.5
        bx = np.minimum((xx * 2.0) % 1.0, 1.0 - ((xx * 2.0) % 1.0))
        by = np.minimum((yy * 2.0) % 1.0, 1.0 - ((yy * 2.0) % 1.0))
        bg = _soft_joint(np.minimum(bx, by), 0.0022, 0.0068)
        b_base = np.array([214, 215, 210], dtype=np.float32)[None, None, :]
        b_alb = b_base * (0.93 + 0.09 * b_n1[..., None] + 0.03 * b_n2[..., None] + 0.05 * b_drift[..., None])
        b_alb *= (1.0 - b_speck[..., None] * 0.55)
        b_grout_col = np.array([190, 191, 185], dtype=np.float32)[None, None, :]
        b_alb = b_alb * (1.0 - bg[..., None]) + b_grout_col * bg[..., None]
        b_h = 0.80 + 0.035 * b_n1 + 0.025 * b_n2 - 0.038 * bg
        b_rough = np.clip(0.64 + 0.12 * b_n2 + 0.18 * bg, 0.58, 0.90)
        _save_pbr(out_dir, "bath_tile", b_alb, b_rough, b_h, 0.72)

        # 6. Refined kitchen honed warm ivory-taupe porcelain slabs (2x2 per sheet)
        k_n1 = _tileable_fbm(size, 61, 4, base_fx=3, base_fy=3)
        k_n2 = _tileable_fbm(size, 63, 5, base_fx=16, base_fy=16, persistence=0.6)
        k_fleck = (rng.random((size, size), dtype=np.float32) > 0.988).astype(np.float32)
        ki_x = np.floor(xx * 2.0).astype(np.int32)
        ki_y = np.floor(yy * 2.0).astype(np.int32)
        k_drift = _tile_hash(ki_x, ki_y, 601) - 0.5
        kx = np.minimum((xx * 2.0) % 1.0, 1.0 - ((xx * 2.0) % 1.0))
        ky = np.minimum((yy * 2.0) % 1.0, 1.0 - ((yy * 2.0) % 1.0))
        kg = _soft_joint(np.minimum(kx, ky), 0.0020, 0.0058)
        k_base = np.array([222, 216, 206], dtype=np.float32)[None, None, :]
        k_alb = k_base * (0.94 + 0.075 * k_n1[..., None] + 0.025 * k_n2[..., None] + 0.04 * k_drift[..., None])
        k_alb = k_alb * (1.0 - 0.07 * k_fleck[..., None])
        k_grout_col = np.array([201, 195, 185], dtype=np.float32)[None, None, :]
        k_alb = k_alb * (1.0 - kg[..., None]) + k_grout_col * kg[..., None]
        k_h = 0.82 + 0.03 * k_n1 + 0.015 * k_n2 - 0.032 * kg
        k_rough = np.clip(0.40 + 0.11 * (1.0 - k_n1) + 0.34 * kg, 0.36, 0.82)
        _save_pbr(out_dir, "kitchen_tile", k_alb, k_rough, k_h, 0.62)

        # 7. Exterior terrace honed sandstone anti-skid tiles (3x3 per sheet, organic stone variation)
        t_n1 = _tileable_fbm(size, 71, 5, base_fx=4, base_fy=4)
        t_n2 = _tileable_fbm(size, 73, 5, base_fx=16, base_fy=16, persistence=0.6)
        ti_x = np.floor(xx * 3.0).astype(np.int32)
        ti_y = np.floor(yy * 3.0).astype(np.int32)
        t_drift = _tile_hash(ti_x, ti_y, 701) - 0.5
        t_warm = _tile_hash(ti_x, ti_y, 702) - 0.5
        tx = np.minimum((xx * 3.0) % 1.0, 1.0 - ((xx * 3.0) % 1.0))
        ty = np.minimum((yy * 3.0) % 1.0, 1.0 - ((yy * 3.0) % 1.0))
        tg = _soft_joint(np.minimum(tx, ty), 0.003, 0.009)
        t_base = np.array([194, 182, 164], dtype=np.float32)[None, None, :]
        t_alb = t_base * (0.90 + 0.13 * t_n1[..., None] + 0.04 * t_n2[..., None] + 0.09 * t_drift[..., None])
        t_alb[..., 0] += 6.0 * t_warm
        t_alb[..., 2] -= 5.0 * t_warm
        t_grout_col = np.array([164, 154, 139], dtype=np.float32)[None, None, :]
        t_alb = t_alb * (1.0 - tg[..., None]) + t_grout_col * tg[..., None]
        t_h = 0.78 + 0.06 * t_n1 + 0.03 * t_n2 - 0.048 * tg
        t_rough = np.clip(0.74 + 0.12 * t_n2 + 0.10 * tg, 0.68, 0.94)
        _save_pbr(out_dir, "terrace_tile", t_alb, t_rough, t_h, 0.95)

        # 8. Cool-roof heat-reflective matte travertine terrace tile (3x3 per sheet)
        r_n1 = _tileable_fbm(size, 81, 4, base_fx=4, base_fy=4)
        r_n2 = _tileable_fbm(size, 83, 4, base_fx=12, base_fy=12)
        ri_x = np.floor(xx * 3.0).astype(np.int32)
        ri_y = np.floor(yy * 3.0).astype(np.int32)
        r_drift = _tile_hash(ri_x, ri_y, 801) - 0.5
        rx = np.minimum((xx * 3.0) % 1.0, 1.0 - ((xx * 3.0) % 1.0))
        ry = np.minimum((yy * 3.0) % 1.0, 1.0 - ((yy * 3.0) % 1.0))
        rg = _soft_joint(np.minimum(rx, ry), 0.0028, 0.0082)
        r_base = np.array([207, 199, 187], dtype=np.float32)[None, None, :]
        r_alb = r_base * (0.93 + 0.09 * r_n1[..., None] + 0.03 * r_n2[..., None] + 0.065 * r_drift[..., None])
        r_grout_col = np.array([182, 174, 163], dtype=np.float32)[None, None, :]
        r_alb = r_alb * (1.0 - rg[..., None]) + r_grout_col * rg[..., None]
        r_h = 0.80 + 0.045 * r_n1 + 0.02 * r_n2 - 0.04 * rg
        r_rough = np.clip(0.82 + 0.10 * r_n2 + 0.06 * rg, 0.78, 0.96)
        _save_pbr(out_dir, "roof_tile", r_alb, r_rough, r_h, 0.75)

        # 9. Architectural staggered basalt/sandstone driveway pavers (6 rows x 3 cols)
        p_n1 = _tileable_fbm(size, 91, 5, base_fx=6, base_fy=6)
        p_n2 = _tileable_fbm(size, 93, 5, base_fx=18, base_fy=18, persistence=0.6)
        pr = np.floor(yy * 6.0).astype(np.int32)
        pv = (yy * 6.0) % 1.0
        p_coord = xx * 3.0 + (pr % 2) * 0.5
        pc = np.floor(p_coord).astype(np.int32) % 3
        pu = p_coord % 1.0
        pg = np.maximum(
            _soft_joint(np.minimum(pv, 1.0 - pv), 0.008, 0.028),
            _soft_joint(np.minimum(pu, 1.0 - pu), 0.004, 0.015),
        )
        p_drift = _tile_hash(pc, pr, 901) - 0.5
        p_warm = _tile_hash(pc, pr, 902) - 0.5
        p_base = np.array([148, 146, 142], dtype=np.float32)[None, None, :]
        p_alb = p_base * (0.90 + 0.15 * p_n1[..., None] + 0.05 * p_n2[..., None] + 0.14 * p_drift[..., None])
        p_alb[..., 0] += 6.0 * p_warm
        p_alb[..., 2] -= 5.0 * p_warm
        p_grout_col = np.array([116, 114, 110], dtype=np.float32)[None, None, :]
        p_alb = p_alb * (1.0 - 0.85 * pg[..., None]) + p_grout_col * (0.85 * pg[..., None])
        p_h = 0.78 + 0.07 * p_n1 + 0.03 * p_n2 - 0.07 * pg
        p_rough = np.clip(0.80 + 0.12 * p_n2 + 0.08 * pg, 0.74, 0.96)
        _save_pbr(out_dir, "paving_stone", p_alb, p_rough, p_h, 1.35)

        # 10. Honed Absolute Charcoal / Black Pearl Indian granite (countertops, sills, skirting)
        g_n = _tileable_fbm(size, 101, 5, base_fx=6, base_fy=6)
        g_fine = _tileable_fbm(size, 103, 5, base_fx=28, base_fy=28, persistence=0.65)
        g_speck = np.power(_tileable_fbm(size, 107, 5, base_fx=42, base_fy=42, persistence=0.7), 3.6)
        g_micro = (rng.random((size, size), dtype=np.float32) > 0.985).astype(np.float32) * 0.45
        g_alb = np.array([38, 40, 44], dtype=np.float32)[None, None, :] * (0.78 + 0.42 * g_n[..., None] + 0.18 * g_fine[..., None])
        g_alb += np.array([56, 54, 52], dtype=np.float32)[None, None, :] * g_speck[..., None]
        g_alb += np.array([48, 52, 56], dtype=np.float32)[None, None, :] * g_micro[..., None]
        g_rough = np.clip(0.24 + 0.12 * (1.0 - g_fine) - 0.08 * g_speck, 0.18, 0.40)
        _save_pbr(out_dir, "granite_dark", g_alb, g_rough, g_n * 0.25 + g_fine * 0.35 + g_speck * 0.2, 0.50)

        # 11. Honed warm-grey Sadarahalli granite (stair treads, plinth, architectural coping)
        gg_n = _tileable_fbm(size, 108, 5, base_fx=5, base_fy=5)
        gg_fine = _tileable_fbm(size, 109, 5, base_fx=24, base_fy=24, persistence=0.65)
        gg_dark = np.power(_tileable_fbm(size, 110, 5, base_fx=38, base_fy=38, persistence=0.7), 2.8)
        gg_alb = np.array([138, 134, 128], dtype=np.float32)[None, None, :] * (0.86 + 0.22 * gg_n[..., None] + 0.10 * gg_fine[..., None])
        gg_alb *= (1.0 - 0.24 * gg_dark[..., None])
        gg_rough = np.clip(0.42 + 0.14 * (1.0 - gg_fine), 0.36, 0.62)
        _save_pbr(out_dir, "granite_grey", gg_alb, gg_rough, gg_n * 0.35 + gg_fine * 0.4, 0.75)

        # 12. Natural oiled Indian teak wood (vertical grain along Y for doors, trims, pooja)
        tw_fib = _tileable_fbm(size, 111, 5, base_fx=26, base_fy=2, persistence=0.58)
        tw_pore = _tileable_fbm(size, 113, 4, base_fx=64, base_fy=8, persistence=0.55)
        tw_warp = _tileable_fbm(size, 117, 3, base_fx=5, base_fy=2, persistence=0.5) - 0.5
        tw_f = _sample_periodic(tw_fib, xx + 0.045 * tw_warp, yy + 0.06 * tw_warp)
        tw_p = _sample_periodic(tw_pore, xx + 0.03 * tw_warp, yy * 1.4)
        tw_light = np.array([132, 88, 52], dtype=np.float32)[None, None, :]
        tw_dark = np.array([76, 46, 26], dtype=np.float32)[None, None, :]
        tw_mix = np.clip(0.60 * tw_f + 0.40 * (1.0 - tw_p), 0.0, 1.0)
        tw_alb = tw_light * (1.0 - 0.68 * tw_mix[..., None]) + tw_dark * (0.68 * tw_mix[..., None])
        tw_rough = np.clip(0.40 + 0.16 * tw_p + 0.06 * (1.0 - tw_f), 0.36, 0.62)
        _save_pbr(out_dir, "teak_wood", tw_alb, tw_rough, 0.55 * tw_f - 0.25 * tw_p + 0.2 * tw_warp, 0.90)

        # 13. Seamless light warm European oak (furniture only — ZERO plank grid seams!)
        ok_fib = _tileable_fbm(size, 118, 5, base_fx=2, base_fy=24, persistence=0.56)
        ok_pore = _tileable_fbm(size, 119, 4, base_fx=8, base_fy=58, persistence=0.55)
        ok_warp = _tileable_fbm(size, 120, 3, base_fx=2, base_fy=5, persistence=0.5) - 0.5
        ok_f = _sample_periodic(ok_fib, xx + 0.05 * ok_warp, yy + 0.04 * ok_warp)
        ok_p = _sample_periodic(ok_pore, xx * 1.3, yy + 0.025 * ok_warp)
        ok_light = np.array([204, 172, 134], dtype=np.float32)[None, None, :]
        ok_dark = np.array([156, 122, 86], dtype=np.float32)[None, None, :]
        ok_mix = np.clip(0.58 * ok_f + 0.42 * (1.0 - ok_p), 0.0, 1.0)
        ok_alb = ok_light * (1.0 - 0.52 * ok_mix[..., None]) + ok_dark * (0.52 * ok_mix[..., None])
        ok_rough = np.clip(0.46 + 0.14 * ok_p, 0.40, 0.66)
        _save_pbr(out_dir, "oak_wood", ok_alb, ok_rough, 0.5 * ok_f - 0.2 * ok_p, 0.72)

        # 14. Natural desaturated Indian Bermuda lawn grass
        lg_macro = _tileable_fbm(size, 121, 4, base_fx=4, base_fy=4)
        lg_tuft = _tileable_fbm(size, 123, 5, base_fx=18, base_fy=18, persistence=0.65)
        lg_blade = _tileable_fbm(size, 127, 5, base_fx=48, base_fy=48, persistence=0.7)
        lg_dry = np.power(lg_macro, 3.0) * 0.28
        lg_alb = np.stack([
            78 + 26 * lg_macro + 16 * lg_tuft + 10 * lg_blade + 32 * lg_dry,
            106 + 34 * lg_macro + 22 * lg_tuft + 10 * lg_blade + 14 * lg_dry,
            60 + 18 * lg_macro + 10 * lg_tuft + 8 * lg_blade - 6 * lg_dry,
        ], axis=-1)
        lg_rough = np.clip(0.89 + 0.08 * lg_blade, 0.85, 0.98)
        _save_pbr(out_dir, "lawn_grass", lg_alb, lg_rough, 0.5 * lg_blade + 0.35 * lg_tuft + 0.15 * lg_macro, 1.55)

        # 15. Weathered architectural matte charcoal asphalt road
        a_macro = _tileable_fbm(size, 131, 4, base_fx=4, base_fy=4)
        a_grit = _tileable_fbm(size, 137, 5, base_fx=32, base_fy=32, persistence=0.7)
        a_fleck = (rng.random((size, size), dtype=np.float32) > 0.975).astype(np.float32) * 0.22
        a_alb = np.array([58, 62, 67], dtype=np.float32)[None, None, :] * (0.84 + 0.28 * a_macro[..., None] + 0.12 * a_grit[..., None])
        a_alb += 26.0 * a_fleck[..., None]
        a_rough = np.clip(0.86 + 0.09 * a_grit, 0.82, 0.96)
        _save_pbr(out_dir, "asphalt_road", a_alb, a_rough, 0.6 * a_grit + 0.4 * a_macro, 1.25)

        # 16. Soft organic slub linen upholstery (anisotropic cross-fibers, ZERO uniform dot grid moire)
        fb_var = _tileable_fbm(size, 141, 4, base_fx=6, base_fy=6)
        fb_slub_x = _tileable_fbm(size, 145, 4, base_fx=4, base_fy=42, persistence=0.60)
        fb_slub_y = _tileable_fbm(size, 147, 4, base_fx=42, base_fy=4, persistence=0.60)
        fb_fuzz = _tileable_fbm(size, 143, 5, base_fx=28, base_fy=28, persistence=0.65)
        weave = 0.36 * fb_slub_x + 0.36 * fb_slub_y + 0.28 * fb_fuzz
        fb_alb = np.array([226, 222, 216], dtype=np.float32)[None, None, :] * (0.94 + 0.08 * weave[..., None] + 0.04 * (fb_var[..., None] - 0.5))
        fb_rough = np.clip(0.90 + 0.06 * (1.0 - weave), 0.86, 0.98)
        _save_pbr(out_dir, "fabric_weave", fb_alb, fb_rough, 0.5 * weave + 0.5 * fb_fuzz, 0.45)

        # 17. Organic furrowed tree bark
        bk_f = _tileable_fbm(size, 151, 5, base_fx=16, base_fy=3, persistence=0.62)
        bk_fine = _tileable_fbm(size, 157, 5, base_fx=28, base_fy=10, persistence=0.65)
        bk_h = 0.65 * bk_f + 0.35 * bk_fine
        bk_dark = np.array([58, 44, 32], dtype=np.float32)[None, None, :]
        bk_light = np.array([104, 82, 62], dtype=np.float32)[None, None, :]
        bk_alb = bk_dark * (1.0 - bk_h[..., None]) + bk_light * bk_h[..., None]
        bk_rough = np.clip(0.90 + 0.08 * (1.0 - bk_h), 0.86, 0.98)
        _save_pbr(out_dir, "bark_wood", bk_alb, bk_rough, bk_h, 2.2)

        # 18. Split-face ledge stone: 12 courses, staggered lengths, tone varies per stone
        rows = 12
        ry = yy * rows
        iy = np.floor(ry)
        n_in_row = 3 + (_tile_hash(np.zeros_like(iy), iy, 71) * 3).astype(np.int32)
        shift = _tile_hash(np.ones_like(iy), iy, 73)
        rx = ((xx + shift) % 1.0) * n_in_row
        ix = np.floor(rx) % n_in_row
        dx = np.minimum(rx % 1.0, 1.0 - rx % 1.0) / n_in_row
        dy = np.minimum(ry % 1.0, 1.0 - ry % 1.0) / rows
        ls_face = _soft_joint(np.minimum(dx, dy), 0.002, 0.007)
        ls_tone = _tile_hash(ix, iy, 77)
        ls_n = _tileable_fbm(size, 81, 5, base_fx=10, base_fy=14, persistence=0.6)
        ls_h = ls_face * (0.45 + 0.35 * ls_tone + 0.20 * ls_n)
        ls_a = np.array([206, 190, 168], dtype=np.float32)[None, None, :]
        ls_b = np.array([160, 148, 134], dtype=np.float32)[None, None, :]
        ls_alb = ls_a * ls_tone[..., None] + ls_b * (1.0 - ls_tone[..., None])
        ls_alb = ls_alb * (0.80 + 0.32 * ls_n[..., None]) * (0.62 + 0.38 * ls_face[..., None])
        _save_pbr(out_dir, "ledge_stone", ls_alb, np.clip(0.82 + 0.12 * ls_n, 0.7, 0.96), ls_h, 2.6)

        # 19. Glazed metro tile (running bond, 4 x 8 per sheet)
        my = yy * 8
        my_i = np.floor(my)
        mx = (xx * 4 + 0.5 * (my_i % 2)) % 4
        mdx = np.minimum(mx % 1.0, 1.0 - mx % 1.0) / 4
        mdy = np.minimum(my % 1.0, 1.0 - my % 1.0) / 8
        mt_face = _soft_joint(np.minimum(mdx, mdy), 0.0015, 0.005)
        mt_tone = _tile_hash(np.floor(mx), my_i, 91)
        mt_col = np.array([224, 224, 212], dtype=np.float32)[None, None, :] * (0.95 + 0.06 * mt_tone[..., None])
        mt_grout = np.array([186, 183, 174], dtype=np.float32)[None, None, :]
        mt_alb = mt_col * mt_face[..., None] + mt_grout * (1.0 - mt_face[..., None])
        _save_pbr(out_dir, "metro_tile", mt_alb, 0.75 - 0.55 * mt_face, mt_face, 1.2)

        with open(version_path, "w", encoding="utf-8") as vf:
            vf.write(TEXTURE_VERSION + "\n")

    result = {}
    for n in names:
        result[n] = {
            "albedo": os.path.join(out_dir, f"{n}_albedo.png"),
            "rough": os.path.join(out_dir, f"{n}_rough.png"),
            "normal": os.path.join(out_dir, f"{n}_normal.png"),
        }
    # Scanned / high-resolution sets prepared once by blender/tools/prepare_scans.py.
    hd_dir = os.path.join(out_dir, "hd")
    for f in sorted(os.listdir(hd_dir)) if os.path.isdir(hd_dir) else ():
        if f.endswith("_albedo.jpg"):
            n = f[:-11]
            result[f"hd_{n}"] = {k: os.path.join(hd_dir, f"{n}_{k}.jpg") for k in ("albedo", "rough", "normal")}
    return result


if __name__ == "__main__":
    import sys
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "assets", "textures")
    res = ensure_textures(out, 512)
    print(f"Generated {len(res)} PBR texture sets ({TEXTURE_VERSION}) in {out}")
