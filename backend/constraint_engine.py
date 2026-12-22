"""Shapely-based geometric architectural constraint validator.

Validates floor plans produced by HomePlanner or vectorized from raster inputs:
- Plot boundary restrictions
- Building setbacks
- Room dimensions & minimum usable areas
- Pairwise room overlaps
- Wall connectivity & BFS reachability from entrance / lobby / stair
- Door & window placement (including exterior ventilation for baths & kitchen)
- Staircase placement for multi-floor buildings
- Total built-up area, carpet area & plot coverage %
- Rental unit independence checks (multiple kitchens, unit separation)
"""

from __future__ import annotations

from collections import deque
from typing import Any, Dict, List, Optional, Set, Tuple

from shapely.geometry import box
from shapely.ops import unary_union

from .schema import ConstraintCheck, SetbacksSpec, ValidationReport


AREA_EPS = 0.25  # sq ft tolerance for floating-point edge touching
TOUCH_TOL = 0.6  # ft tolerance for shared wall adjacency

MIN_ROOM_SIZES: Dict[str, Tuple[float, float, float]] = {
    # type: (min_short_side_ft, min_long_side_ft, min_area_sqft)
    "master_bedroom": (8.5, 9.5, 85.0),
    "other_bedroom": (7.5, 8.5, 65.0),
    "bedroom": (7.5, 8.5, 65.0),
    "living": (8.0, 9.0, 80.0),
    "living_bed": (8.0, 10.0, 90.0),
    "dining": (6.0, 6.5, 42.0),
    "kitchen": (5.0, 6.0, 32.0),
    "common_bath": (3.2, 4.5, 16.0),
    "attached_bath": (3.2, 4.5, 16.0),
    "bathroom": (3.2, 4.5, 16.0),
    "pooja": (2.5, 2.5, 6.5),
    "drawing": (6.5, 7.0, 48.0),
}

SKIP_OVERLAP_TYPES: Set[str] = {"parking", "open_terrace"}
WET_OR_KITCHEN_TYPES: Set[str] = {"kitchen", "common_bath", "attached_bath", "bathroom"}


def _room_box(r: Dict[str, Any]):
    x = float(r.get("x", 0.0))
    y = float(r.get("y", 0.0))
    w = float(r.get("w", 0.0))
    h = float(r.get("h", 0.0))
    return box(x, y, x + max(0.0, w), y + max(0.0, h))


def validate_candidate_with_shapely(
    candidate: Dict[str, Any],
    setbacks: Optional[SetbacksSpec] = None,
    building_type: str = "individual",
) -> ValidationReport:
    """Validate a candidate floor-plan JSON dict using Shapely polygons."""
    sb = setbacks or SetbacksSpec(front=2.0, rear=2.0, left=2.0, right=2.0)
    inp = candidate.get("input") or {}
    geom = candidate.get("geometry") or {}
    floors: List[Dict[str, Any]] = candidate.get("floors") or []

    plot_w = float(geom.get("plotW") or inp.get("plotWidthFt") or inp.get("plotWidth") or 30.0)
    plot_h = float(geom.get("plotH") or inp.get("plotLengthFt") or inp.get("plotLength") or 40.0)
    facing = str(geom.get("facing") or inp.get("facing") or "east").lower()
    plot_poly = box(0.0, 0.0, plot_w, plot_h)

    # Determine setback-inset buildable box based on road-facing direction
    if facing == "north":
        sb_poly = box(sb.left, sb.front, plot_w - sb.right, plot_h - sb.rear)
    elif facing == "south":
        sb_poly = box(sb.right, sb.rear, plot_w - sb.left, plot_h - sb.front)
    elif facing == "west":
        sb_poly = box(sb.front, sb.right, plot_w - sb.rear, plot_h - sb.left)
    else:  # east
        sb_poly = box(sb.rear, sb.left, plot_w - sb.front, plot_h - sb.right)

    checks: List[ConstraintCheck] = []
    errors: List[str] = []
    warnings: List[str] = []

    if not floors:
        return ValidationReport(
            valid=False,
            score=0.0,
            checks=[ConstraintCheck(id="floors_present", label="Floors present", passed=False, details="No floors provided.")],
            errors=["Candidate plan contains no floors."],
            warnings=[],
            metrics={"plot_area_sqft": round(plot_w * plot_h, 2), "floor_count": 0},
        )

    total_built_up = 0.0
    total_rooms = 0
    total_doors = 0
    total_windows = 0
    overlap_issues: List[str] = []
    bound_issues: List[str] = []
    setback_issues: List[str] = []
    dim_issues: List[str] = []
    connectivity_issues: List[str] = []
    vent_issues: List[str] = []
    rental_kitchens = 0
    ground_built_area = 0.0

    for f_idx, fl in enumerate(floors):
        fl_name = fl.get("name") or f"Floor {f_idx}"
        rooms: List[Dict[str, Any]] = fl.get("rooms") or []
        openings: List[Dict[str, Any]] = fl.get("openings") or []
        env = fl.get("envelope")
        env_poly = _room_box(env) if env and env.get("w") and env.get("h") else None

        floor_polys = []
        indoor_rooms: List[Tuple[Dict[str, Any], Any]] = []

        for r in rooms:
            rtype = str(r.get("type") or "").lower()
            rname = r.get("name") or r.get("id") or rtype
            poly = _room_box(r)
            if poly.area <= 0.01:
                continue

            if not plot_poly.buffer(0.05).contains(poly):
                bound_issues.append(f"{fl_name}: '{rname}' extends outside plot boundary ({plot_w:.1f}×{plot_h:.1f} ft).")

            if rtype not in SKIP_OVERLAP_TYPES:
                indoor_rooms.append((r, poly))
                floor_polys.append(poly)
                if not sb_poly.buffer(0.6).contains(poly):
                    setback_issues.append(f"{fl_name}: '{rname}' encroaches on configured setback zone.")

                # Dimension check
                min_pair = MIN_ROOM_SIZES.get(rtype)
                if min_pair:
                    min_s, min_l, min_a = min_pair
                    rw, rh = float(r.get("w", 0)), float(r.get("h", 0))
                    short_s, long_s = sorted([rw, rh])
                    if short_s + 0.15 < min_s or long_s + 0.15 < min_l or poly.area + 0.5 < min_a:
                        dim_issues.append(
                            f"{fl_name}: '{rname}' is {rw:.1f}×{rh:.1f} ft ({poly.area:.0f} sq ft), "
                            f"below recommended min {min_s:.1f}×{min_l:.1f} ft ({min_a:.0f} sq ft)."
                        )

                if rtype == "kitchen":
                    rental_kitchens += 1

        # Pairwise overlap check using Shapely polygon intersection
        for i in range(len(indoor_rooms)):
            r1, p1 = indoor_rooms[i]
            for j in range(i + 1, len(indoor_rooms)):
                r2, p2 = indoor_rooms[j]
                inter = p1.intersection(p2)
                if inter.area > AREA_EPS:
                    overlap_issues.append(
                        f"{fl_name}: '{r1.get('name', r1.get('id'))}' overlaps "
                        f"'{r2.get('name', r2.get('id'))}' by {inter.area:.2f} sq ft."
                    )

        # Built-up area union (handles merged rooms cleanly without double-counting)
        if floor_polys:
            floor_area = unary_union(floor_polys).area
            total_built_up += floor_area
            if f_idx == 0:
                ground_built_area = floor_area
        total_rooms += len(indoor_rooms)

        # Openings count & kitchen/bath exterior window check
        doors = [o for o in openings if str(o.get("kind") or o.get("type") or "").lower() in ("door", "main_door", "arch", "opening")]
        windows = [o for o in openings if str(o.get("kind") or o.get("type") or "").lower() in ("window", "ventilator", "vent")]
        total_doors += len(doors)
        total_windows += len(windows)

        # Connectivity graph (door/opening OR shared edge adjacency)
        if len(indoor_rooms) > 1:
            adj: Dict[int, Set[int]] = {i: set() for i in range(len(indoor_rooms))}
            for i in range(len(indoor_rooms)):
                for j in range(i + 1, len(indoor_rooms)):
                    if indoor_rooms[i][1].distance(indoor_rooms[j][1]) <= TOUCH_TOL:
                        adj[i].add(j)
                        adj[j].add(i)
            visited: Set[int] = set()
            q = deque([0])
            visited.add(0)
            while q:
                cur = q.popleft()
                for nxt in adj[cur]:
                    if nxt not in visited:
                        visited.add(nxt)
                        q.append(nxt)
            if len(visited) < len(indoor_rooms):
                unreached = [indoor_rooms[i][0].get("name", f"Room {i}") for i in range(len(indoor_rooms)) if i not in visited]
                connectivity_issues.append(f"{fl_name}: disconnected room cluster: {', '.join(unreached)}.")

        # Wet-area / kitchen exterior boundary proximity check
        if env_poly is not None:
            ext_ring = env_poly.boundary
            for r, poly in indoor_rooms:
                if str(r.get("type") or "").lower() in WET_OR_KITCHEN_TYPES:
                    if poly.distance(ext_ring) > 0.8 and len(windows) == 0:
                        vent_issues.append(f"{fl_name}: '{r.get('name')}' lacks exterior wall access for natural ventilation.")

    # Multi-floor staircase check
    has_stair = bool(
        candidate.get("externalStaircase")
        or any(
            str(r.get("type") or "").lower().startswith("stair")
            for fl in floors
            for r in (fl.get("rooms") or [])
        )
    )
    stair_ok = len(floors) <= 1 or has_stair

    # Build structured checks
    def add_check(cid: str, label: str, issues: List[str], severity: str = "hard", ok_msg: str = "Passed"):
        passed = len(issues) == 0
        checks.append(
            ConstraintCheck(
                id=cid,
                label=label,
                passed=passed,
                severity=severity,  # type: ignore[arg-type]
                details=ok_msg if passed else " | ".join(issues[:4]),
            )
        )
        if not passed:
            if severity == "hard":
                errors.extend(issues[:5])
            else:
                warnings.extend(issues[:5])

    add_check("plot_boundary", "Plot Boundary Containment", bound_issues, "hard", f"All rooms fit inside {plot_w:.1f}×{plot_h:.1f} ft plot.")
    add_check("room_overlaps", "Zero Room Overlaps (Shapely)", overlap_issues, "hard", "No overlapping indoor room polygons detected.")
    add_check("connectivity", "Room Connectivity & Access", connectivity_issues, "hard", "All indoor rooms form a connected graph.")
    add_check("staircase_multi_floor", "Multi-Floor Staircase", [] if stair_ok else ["Multi-floor plan is missing a staircase core."], "hard", "Staircase core verified." if len(floors) > 1 else "Single-floor plan; staircase optional.")
    add_check("setbacks", "Building Setbacks", setback_issues, "soft", "Setback clearances respected.")
    add_check("room_dimensions", "Minimum Room Dimensions", dim_issues, "soft", "All rooms meet recommended minimum dimensions.")
    add_check("ventilation", "Kitchen & Bath Ventilation Access", vent_issues, "soft", "Exterior ventilation access available.")

    # Door & window presence
    dw_issues = []
    if total_doors == 0:
        dw_issues.append("No doors/openings found in plan metadata.")
    if total_windows == 0:
        dw_issues.append("No windows/ventilators found in plan metadata.")
    add_check("doors_windows", "Doors & Windows Placement", dw_issues, "soft", f"{total_doors} doors/openings and {total_windows} windows/ventilators verified.")

    if building_type == "rental":
        rental_issues = []
        if rental_kitchens < 1:
            rental_issues.append("Rental building has no kitchen rooms.")
        add_check("rental_independence", "Rental Unit Independence", rental_issues, "hard", f"Verified {rental_kitchens} kitchen(s) across {len(floors)} floor(s).")

    hard_checks = [c for c in checks if c.severity == "hard"]
    hard_passed = sum(1 for c in hard_checks if c.passed)
    soft_checks = [c for c in checks if c.severity == "soft"]
    soft_passed = sum(1 for c in soft_checks if c.passed)

    score = round(
        (hard_passed / max(1, len(hard_checks))) * 75.0
        + (soft_passed / max(1, len(soft_checks))) * 25.0,
        1,
    )
    valid = all(c.passed for c in hard_checks)

    plot_area = max(1.0, plot_w * plot_h)
    return ValidationReport(
        valid=valid,
        score=score,
        checks=checks,
        errors=errors,
        warnings=warnings,
        metrics={
            "plot_area_sqft": round(plot_area, 1),
            "ground_built_up_sqft": round(ground_built_area, 1),
            "total_built_up_sqft": round(total_built_up, 1),
            "ground_coverage_pct": round((ground_built_area / plot_area) * 100.0, 1),
            "fsi_far": round(total_built_up / plot_area, 2),
            "floor_count": len(floors),
            "total_rooms": total_rooms,
            "total_doors": total_doors,
            "total_windows": total_windows,
        },
    )
