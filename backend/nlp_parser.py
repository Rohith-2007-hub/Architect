"""Deterministic natural-language-to-structured-JSON parser (zero paid APIs)."""

from __future__ import annotations

import re
from typing import Any, Dict

from .schema import (
    FeaturesSpec,
    FloorPlanRequest,
    PlotSpec,
    PreferencesSpec,
    RentalConfigSpec,
    RoomsSpec,
    SetbacksSpec,
    to_genplan_prompt,
    to_homeplanner_engine_input,
)


def parse_natural_language(text: str) -> Dict[str, Any]:
    """Parse free-form architectural requirements into a validated FloorPlanRequest JSON."""
    raw = text.strip()
    low = raw.lower()

    # Plot dimensions: e.g. "30x40 ft", "35 by 55 feet", "10m x 15m"
    plot_w, plot_l, unit = 30.0, 40.0, "feet"
    dim_match = re.search(
        r"(\d+(?:\.\d+)?)\s*(?:ft|feet|m|meters?|yd|yards?)?\s*(?:x|×|by|\*)\s*(\d+(?:\.\d+)?)\s*(ft|feet|m|meters?|yd|yards?)?",
        low,
    )
    if dim_match:
        plot_w = float(dim_match.group(1))
        plot_l = float(dim_match.group(2))
        u_tok = (dim_match.group(3) or "").strip()
        if not u_tok:
            if re.search(r"\bmeters?\b|\bm\b", low):
                u_tok = "meters"
            elif re.search(r"\byards?\b|\byd\b", low):
                u_tok = "yards"
        if u_tok.startswith("m"):
            unit = "meters"
        elif u_tok.startswith("y"):
            unit = "yards"
        else:
            unit = "feet"

    # Plot shape
    shape = "rectangular"
    if "l-shape" in low or "l shape" in low:
        shape = "l_shape"
    elif "square" in low or abs(plot_w - plot_l) < 0.01:
        shape = "square"
    elif "trapezoid" in low:
        shape = "trapezoid"

    # Building type
    building_type = "individual"
    if any(k in low for k in ("rental", "tenant", "apartment", "multi-unit", "multi unit", "flats")):
        building_type = "rental"
    elif "duplex" in low:
        building_type = "duplex"

    # Floors: "G+1", "G+2", "2 floors", "two story"
    floors = 1
    gplus = re.search(r"\bg\s*\+\s*(\d+)\b", low)
    if gplus:
        floors = 1 + int(gplus.group(1))
    else:
        fl_match = re.search(r"(\d+)\s*(?:floors?|storeys?|stories|levels?)", low)
        if fl_match:
            floors = int(fl_match.group(1))
        elif "two floor" in low or "two story" in low or "double story" in low:
            floors = 2
        elif "three floor" in low or "three story" in low:
            floors = 3
    floors = max(1, min(5, floors))

    # Bedrooms / BHK
    bedrooms = 2
    bhk_match = re.search(r"(\d+)\s*bhk", low)
    bed_match = re.search(r"(\d+)\s*(?:bed(?:room)?s?|br)", low)
    if bhk_match:
        bedrooms = int(bhk_match.group(1))
    elif bed_match:
        bedrooms = int(bed_match.group(1))
    elif "studio" in low:
        bedrooms = 0

    # Bathrooms
    bath_match = re.search(r"(\d+)\s*(?:bath(?:room)?s?|toilets?|wc)", low)
    bathrooms = int(bath_match.group(1)) if bath_match else max(1, bedrooms)

    # Kitchens
    kit_match = re.search(r"(\d+)\s*kitchens?", low)
    kitchen = int(kit_match.group(1)) if kit_match else (2 if building_type == "rental" else 1)

    # Living / dining / pooja / drawing / utility
    living_room = 0 if "no living" in low else 1
    dining_room = 0 if "no dining" in low else 1
    pooja_room = 1 if any(k in low for k in ("pooja", "puja", "prayer")) and "no pooja" not in low else 0
    drawing_room = 1 if "drawing" in low and "no drawing" not in low else 0
    utility = 1 if "utility" in low or "wash area" in low else 0

    # Entrance / facing
    entrance = "east"
    for d in ("north", "south", "east", "west"):
        if re.search(rf"\b{d}(?:[\s-]*facing|[\s-]*entry|[\s-]*entrance)?\b", low):
            entrance = d
            break

    # Vastu
    vastu = "no vastu" not in low and "non-vastu" not in low and "without vastu" not in low

    # Features
    parking = "no parking" not in low and "without parking" not in low
    parking_type = "single_car"
    if not parking:
        parking_type = "none"
    elif any(k in low for k in ("two car", "2 car", "two-car", "2-car", "double garage")):
        parking_type = "two_car"
    elif any(k in low for k in ("bike", "scooter", "two wheeler", "2-wheeler")):
        parking_type = "bike"
    elif "car" in low or "garage" in low or "porch" in low:
        parking_type = "single_car"

    balcony = "balcony" in low and "no balcony" not in low
    staircase = floors > 1 or ("stair" in low and "no stair" not in low)
    lift = any(k in low for k in ("lift", "elevator")) and "no lift" not in low

    # Setbacks
    sb_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:ft|feet)?\s*setback", low)
    side_sb = float(sb_match.group(1)) if sb_match else 2.0

    # Rental specifics
    rental_cfg = None
    if building_type == "rental":
        upf_match = re.search(r"(\d+)\s*(?:units?|flats?|portions?)\s*(?:per|/)\s*floor", low)
        upf = max(1, min(4, int(upf_match.group(1)))) if upf_match else 2
        stair_cfg = "internal_common"
        if "external stair" in low or "outside stair" in low:
            stair_cfg = "external_common"
        elif "rear stair" in low or "back stair" in low:
            stair_cfg = "rear_common"
        ent_cfg = "common" if "common entrance" in low else "separate"
        rental_cfg = RentalConfigSpec(
            units_per_floor=upf,
            stair_config=stair_cfg,
            entrance_config=ent_cfg,
        )

    req = FloorPlanRequest(
        plot=PlotSpec(width=plot_w, length=plot_l, unit=unit, shape=shape),
        floors=floors,
        building_type=building_type,
        rooms=RoomsSpec(
            bedrooms=bedrooms,
            bathrooms=bathrooms,
            kitchen=kitchen,
            living_room=living_room,
            dining_room=dining_room,
            pooja_room=pooja_room,
            drawing_room=drawing_room,
            utility=utility,
        ),
        features=FeaturesSpec(
            parking=parking,
            parking_type=parking_type,
            balcony=balcony,
            staircase=staircase,
            utility_area=utility > 0,
            lift=lift,
        ),
        preferences=PreferencesSpec(vastu=vastu, entrance=entrance),
        setbacks=SetbacksSpec(front=max(2.0, side_sb), rear=side_sb, left=side_sb, right=side_sb),
        rental=rental_cfg,
        prompt_text=raw,
    )

    return {
        "structured": req.model_dump(),
        "genplan_prompt": to_genplan_prompt(req),
        "engine_input": to_homeplanner_engine_input(req),
    }
