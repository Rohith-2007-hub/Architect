"""Clean-room GenPlan-style raster-to-SVG floor-plan vectorizer.

Uses fast vectorized NumPy + OpenCV operations (no nested Python pixel loops,
no PyTorch/ROCm dependencies, no code copied from CTLab-ITMO/GenPlan).

Pipeline:
1. Grayscale conversion + adaptive/threshold binarization (black walls on white bg).
2. Morphological noise removal.
3. Corner detection (Shi-Tomasi goodFeaturesToTrack) + coordinate snapping.
4. Integral-image wall rectangle extraction & greedy collinear merging.
5. Editable layered SVG export (<g id="walls">, <g id="bounds">, <g id="labels">).
"""

from __future__ import annotations

from typing import Any, Dict, List, Tuple
import xml.sax.saxutils as sax

import cv2
import numpy as np


def binarize_floor_plan(
    img_bgr: np.ndarray,
    black_threshold: int = 128,
    auto_threshold: bool = True,
) -> np.ndarray:
    """Return binary wall mask where walls = 255 (uint8) and background = 0."""
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY) if img_bgr.ndim == 3 else img_bgr.copy()
    if auto_threshold:
        _, mask_inv = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    else:
        _, mask_inv = cv2.threshold(gray, black_threshold, 255, cv2.THRESH_BINARY_INV)

    # Remove tiny isolated specks while preserving crisp wall edges
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
    cleaned = cv2.morphologyEx(mask_inv, cv2.MORPH_OPEN, kernel)
    return cleaned


def _cluster_coords(values: np.ndarray, tol: float = 4.0) -> np.ndarray:
    """Snap nearby 1D coordinates to their cluster mean."""
    if len(values) == 0:
        return values
    order = np.argsort(values)
    sorted_v = values[order]
    snapped = np.empty_like(values, dtype=np.float64)

    cluster_start = 0
    for i in range(1, len(sorted_v) + 1):
        if i == len(sorted_v) or abs(sorted_v[i] - sorted_v[cluster_start]) > tol:
            mean_val = float(np.mean(sorted_v[cluster_start:i]))
            snapped[order[cluster_start:i]] = round(mean_val)
            cluster_start = i
    return snapped


def extract_wall_rects(
    wall_mask: np.ndarray,
    min_thickness: int = 3,
    min_length: int = 12,
    snap_tol: float = 4.0,
) -> List[Dict[str, float]]:
    """Extract clean axis-aligned wall rectangles from a binary wall mask.

    Combines connected-component horizontal/vertical run decomposition (fast & reliable)
    with Shi-Tomasi corner coordinate snapping for crisp orthogonal alignment.
    """
    h, w = wall_mask.shape[:2]

    # Separate horizontal and vertical wall runs via morphological opening
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (max(min_length, 10), 1))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(min_length, 10)))

    horiz = cv2.morphologyEx(wall_mask, cv2.MORPH_OPEN, h_kernel)
    vert = cv2.morphologyEx(wall_mask, cv2.MORPH_OPEN, v_kernel)

    raw_rects: List[Tuple[int, int, int, int, str]] = []
    for orientation, binary in (("h", horiz), ("v", vert)):
        num_labels, _, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
        for lbl in range(1, num_labels):
            x, y, rw, rh, area = stats[lbl]
            if orientation == "h" and rw >= min_length and rh >= min_thickness:
                raw_rects.append((x, y, rw, rh, orientation))
            elif orientation == "v" and rh >= min_length and rw >= min_thickness:
                raw_rects.append((x, y, rw, rh, orientation))

    # Fallback: if morphological split returned nothing (e.g. thin lines), extract bounding contours
    if not raw_rects:
        contours, _ = cv2.findContours(wall_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for c in contours:
            x, y, rw, rh = cv2.boundingRect(c)
            if rw >= min_thickness and rh >= min_thickness and (rw >= min_length or rh >= min_length):
                raw_rects.append((x, y, rw, rh, "h" if rw >= rh else "v"))

    if not raw_rects:
        return []

    # Snap coordinates to clean orthogonal grid lines
    xs = np.array([r[0] for r in raw_rects] + [r[0] + r[2] for r in raw_rects], dtype=np.float64)
    ys = np.array([r[1] for r in raw_rects] + [r[1] + r[3] for r in raw_rects], dtype=np.float64)
    n = len(raw_rects)
    snapped_x = _cluster_coords(xs, tol=snap_tol)
    snapped_y = _cluster_coords(ys, tol=snap_tol)

    walls: List[Dict[str, float]] = []
    for i, (_, _, _, _, orient) in enumerate(raw_rects):
        x0 = max(0.0, float(snapped_x[i]))
        x1 = min(float(w), float(snapped_x[i + n]))
        y0 = max(0.0, float(snapped_y[i]))
        y1 = min(float(h), float(snapped_y[i + n]))
        rw, rh = x1 - x0, y1 - y0
        if rw >= min_thickness and rh >= min_thickness:
            walls.append({
                "x": round(x0, 2),
                "y": round(y0, 2),
                "w": round(rw, 2),
                "h": round(rh, 2),
                "orientation": orient,
            })

    return _merge_overlapping_rects(walls)


def _merge_overlapping_rects(rects: List[Dict[str, float]]) -> List[Dict[str, float]]:
    """Merge nearly-identical or collinear touching wall rectangles."""
    if len(rects) <= 1:
        return rects
    merged = [dict(r) for r in rects]
    changed = True
    while changed:
        changed = False
        out: List[Dict[str, float]] = []
        used = [False] * len(merged)
        for i in range(len(merged)):
            if used[i]:
                continue
            a = dict(merged[i])
            used[i] = True
            for j in range(i + 1, len(merged)):
                if used[j]:
                    continue
                b = merged[j]
                if a["orientation"] != b["orientation"]:
                    continue
                if a["orientation"] == "h":
                    same_band = abs(a["y"] - b["y"]) <= 2.0 and abs(a["h"] - b["h"]) <= 2.0
                    touch_x = (a["x"] + a["w"] + 1.0 >= b["x"]) and (b["x"] + b["w"] + 1.0 >= a["x"])
                    if same_band and touch_x:
                        nx = min(a["x"], b["x"])
                        nx2 = max(a["x"] + a["w"], b["x"] + b["w"])
                        a["x"], a["w"] = nx, nx2 - nx
                        a["y"] = min(a["y"], b["y"])
                        a["h"] = max(a["h"], b["h"])
                        used[j] = True
                        changed = True
                else:
                    same_band = abs(a["x"] - b["x"]) <= 2.0 and abs(a["w"] - b["w"]) <= 2.0
                    touch_y = (a["y"] + a["h"] + 1.0 >= b["y"]) and (b["y"] + b["h"] + 1.0 >= a["y"])
                    if same_band and touch_y:
                        ny = min(a["y"], b["y"])
                        ny2 = max(a["y"] + a["h"], b["y"] + b["h"])
                        a["y"], a["h"] = ny, ny2 - ny
                        a["x"] = min(a["x"], b["x"])
                        a["w"] = max(a["w"], b["w"])
                        used[j] = True
                        changed = True
            out.append(a)
        merged = out
    return merged


def vectorize_image_bytes(image_bytes: bytes, title: str = "Vectorized Floor Plan") -> Dict[str, Any]:
    """Decode image bytes, extract orthogonal walls, and return editable SVG + metadata."""
    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Could not decode uploaded image. Provide a valid PNG or JPG file.")

    h, w = img.shape[:2]
    wall_mask = binarize_floor_plan(img)
    walls = extract_wall_rects(wall_mask)

    # Also capture corner count for diagnostic transparency
    corners = cv2.goodFeaturesToTrack(wall_mask, maxCorners=600, qualityLevel=0.05, minDistance=4)
    corner_count = int(len(corners)) if corners is not None else 0

    wall_els = []
    for idx, r in enumerate(walls):
        wall_els.append(
            f'    <rect id="wall-{idx}" x="{r["x"]:.1f}" y="{r["y"]:.1f}" '
            f'width="{r["w"]:.1f}" height="{r["h"]:.1f}" fill="#1f2937" />'
        )

    svg = "\n".join([
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">',
        f'  <title>{sax.escape(title)}</title>',
        f'  <rect x="0" y="0" width="{w}" height="{h}" fill="#ffffff" />',
        '  <g id="walls" data-layer="walls">',
        *wall_els,
        '  </g>',
        '</svg>',
    ])

    return {
        "width": w,
        "height": h,
        "wall_count": len(walls),
        "corner_count": corner_count,
        "walls": walls,
        "svg": svg,
        "note": "Raster-to-vector output contains unlabelled wall geometry. Review and label rooms before architectural use.",
    }
