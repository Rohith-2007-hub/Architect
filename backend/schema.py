"""Structured Pydantic schemas for HomePlanner generation pipeline."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


UnitType = Literal["feet", "ft", "meters", "m", "yards", "yd"]
FacingDir = Literal["north", "south", "east", "west"]
BuildingType = Literal["individual", "rental", "duplex"]
PlotShape = Literal["rectangular", "square", "l_shape", "trapezoid", "custom"]


class PlotSpec(BaseModel):
    width: float = Field(..., gt=0, description="Plot width in specified unit")
    length: float = Field(..., gt=0, description="Plot length in specified unit")
    unit: UnitType = Field(default="feet")
    shape: PlotShape = Field(default="rectangular")


class RoomsSpec(BaseModel):
    bedrooms: int = Field(default=2, ge=0, le=12)
    bathrooms: int = Field(default=2, ge=0, le=12)
    kitchen: int = Field(default=1, ge=0, le=8)
    living_room: int = Field(default=1, ge=0, le=6)
    dining_room: int = Field(default=1, ge=0, le=6)
    pooja_room: int = Field(default=0, ge=0, le=2)
    drawing_room: int = Field(default=0, ge=0, le=2)
    utility: int = Field(default=0, ge=0, le=8)
    dimensions: Optional[Dict[str, Dict[str, float]]] = Field(
        default=None,
        description="Optional target room dimensions {room_name: {width: ft, length: ft}}",
    )


class FeaturesSpec(BaseModel):
    parking: bool = True
    parking_type: Literal["none", "bike", "single_car", "two_car"] = "single_car"
    balcony: bool = False
    staircase: bool = True
    utility_area: bool = False
    lift: bool = False


class SetbacksSpec(BaseModel):
    front: float = Field(default=3.0, ge=0)
    rear: float = Field(default=2.0, ge=0)
    left: float = Field(default=2.0, ge=0)
    right: float = Field(default=2.0, ge=0)


class PreferencesSpec(BaseModel):
    vastu: bool = True
    entrance: FacingDir = "east"


class RentalConfigSpec(BaseModel):
    units_per_floor: int = Field(default=2, ge=1, le=4)
    stair_config: Literal["external_common", "internal_common", "rear_common"] = "internal_common"
    entrance_config: Literal["common", "separate"] = "separate"
    unit_types: Optional[List[Literal["studio", "1bhk", "2bhk", "3bhk"]]] = None


class FloorPlanRequest(BaseModel):
    plot: PlotSpec
    floors: int = Field(default=1, ge=1, le=5)
    building_type: BuildingType = "individual"
    rooms: RoomsSpec = Field(default_factory=RoomsSpec)
    features: FeaturesSpec = Field(default_factory=FeaturesSpec)
    preferences: PreferencesSpec = Field(default_factory=PreferencesSpec)
    setbacks: SetbacksSpec = Field(default_factory=SetbacksSpec)
    rental: Optional[RentalConfigSpec] = None
    prompt_text: Optional[str] = None
    use_sdxl: bool = Field(
        default=False,
        description="Opt-in local SDXL raster generation (requires CUDA GPU or high-RAM machine + diffusers).",
    )
    export_formats: List[Literal["svg", "dxf", "obj", "gltf", "json"]] = Field(
        default_factory=lambda: ["svg", "dxf", "obj", "gltf", "json"]
    )
    candidate_plan: Optional[Dict[str, Any]] = Field(
        default=None,
        description="Optional validated HomePlanner engine candidate JSON for Shapely validation & CAD/3D export.",
    )


class ParsePromptRequest(BaseModel):
    text: str = Field(..., min_length=3, max_length=2000)


class ValidatePlanRequest(BaseModel):
    candidate: Dict[str, Any]
    setbacks: Optional[SetbacksSpec] = None
    building_type: BuildingType = "individual"


class ConstraintCheck(BaseModel):
    id: str
    label: str
    passed: bool
    severity: Literal["hard", "soft", "info"] = "hard"
    details: str


class ValidationReport(BaseModel):
    valid: bool
    score: float
    checks: List[ConstraintCheck]
    errors: List[str]
    warnings: List[str]
    metrics: Dict[str, Any]
    disclaimer: str = (
        "Not structurally approved or construction-ready. "
        "Verify local municipal bylaws, statutory setbacks, fire safety, "
        "and structural engineering with a licensed professional before construction."
    )


def normalize_unit_to_ft(value: float, unit: str) -> float:
    u = unit.lower().strip()
    if u in ("m", "meter", "meters"):
        return round(value * 3.28084, 3)
    if u in ("yd", "yard", "yards"):
        return round(value * 3.0, 3)
    return round(value, 3)


def to_genplan_prompt(req: FloorPlanRequest) -> str:
    """Build a minimalist architectural prompt suitable for optional SDXL generation."""
    w_ft = normalize_unit_to_ft(req.plot.width, req.plot.unit)
    l_ft = normalize_unit_to_ft(req.plot.length, req.plot.unit)
    parts = [
        f"Minimalist 2D architectural floor plan of a {w_ft:.0f}x{l_ft:.0f} ft "
        f"{req.plot.shape.replace('_', ' ')} plot",
        f"{req.floors}-floor {req.building_type} residential house",
        f"{req.rooms.bedrooms} bedrooms, {req.rooms.bathrooms} bathrooms",
    ]
    if req.rooms.kitchen:
        parts.append(f"{req.rooms.kitchen} kitchen")
    if req.rooms.living_room:
        parts.append("living room")
    if req.rooms.dining_room:
        parts.append("dining room")
    if req.rooms.pooja_room:
        parts.append("pooja room")
    if req.features.balcony:
        parts.append("balcony")
    if req.features.parking:
        parts.append(f"{req.features.parking_type.replace('_', ' ')} parking")
    if req.features.staircase:
        parts.append("staircase")
    if req.preferences.vastu:
        parts.append(f"{req.preferences.entrance}-facing entrance, Vastu compliant")
    parts.append("clean black walls on pure white background, top-down orthographic view, no text, no labels")
    return ", ".join(parts)


def to_homeplanner_engine_input(req: FloorPlanRequest) -> Dict[str, Any]:
    """Convert structured backend request into existing src/engine input format."""
    unit_map = {"feet": "ft", "ft": "ft", "meters": "m", "m": "m", "yards": "yd", "yd": "yd"}
    floor_key = "G" if req.floors == 1 else f"G+{req.floors - 1}"
    parking_val = req.features.parking_type if req.features.parking else "bike"
    if parking_val == "none":
        parking_val = "bike"
    return {
        "unit": unit_map.get(req.plot.unit, "ft"),
        "plotWidth": req.plot.width,
        "plotLength": req.plot.length,
        "facing": req.preferences.entrance,
        "buildingType": req.building_type,
        "floors": floor_key,
        "bhk": max(1, min(9, req.rooms.bedrooms or 2)),
        "parking": parking_val,
        "hasPooja": req.rooms.pooja_room > 0,
        "hasDrawing": req.rooms.drawing_room > 0,
    }
