"""End-to-end tests for HomePlanner clean-room GenPlan-inspired backend pipeline."""

from __future__ import annotations

import json
import time

import cv2
import numpy as np
from fastapi.testclient import TestClient

from backend.constraint_engine import validate_candidate_with_shapely
from backend.exporters import export_dxf, export_editable_svg, export_gltf, export_obj
from backend.nlp_parser import parse_natural_language
from backend.raster_generator import detect_hardware_capabilities
from backend.server import app
from backend.vectorizer import vectorize_image_bytes


SAMPLE_CANDIDATE = {
    "input": {"plotWidthFt": 30, "plotLengthFt": 40, "facing": "east", "bhk": 2},
    "geometry": {"plotW": 30, "plotH": 40, "facing": "east"},
    "buildingType": "individual",
    "floors": [
        {
            "name": "Ground Floor",
            "envelope": {"x": 3, "y": 3, "w": 22, "h": 34},
            "rooms": [
                {"id": "living", "name": "Living Room", "type": "living", "x": 14, "y": 3, "w": 11, "h": 14},
                {"id": "kitchen", "name": "Kitchen", "type": "kitchen", "x": 14, "y": 17, "w": 11, "h": 7},
                {"id": "master", "name": "Master Bedroom", "type": "master_bedroom", "x": 3, "y": 17, "w": 11, "h": 14},
                {"id": "bath1", "name": "Common Bath", "type": "common_bath", "x": 3, "y": 3, "w": 6, "h": 6},
                {"id": "bed2", "name": "Bedroom 2", "type": "other_bedroom", "x": 3, "y": 9, "w": 11, "h": 8},
            ],
            "walls": [
                {"orientation": "h", "kind": "external", "side": "north", "x0": 3, "y0": 3, "x1": 25, "y1": 3, "thickness": 0.75},
                {"orientation": "h", "kind": "external", "side": "south", "x0": 3, "y0": 31, "x1": 25, "y1": 31, "thickness": 0.75},
                {"orientation": "v", "kind": "external", "side": "west", "x0": 3, "y0": 3, "x1": 3, "y1": 31, "thickness": 0.75},
                {"orientation": "v", "kind": "external", "side": "east", "x0": 25, "y0": 3, "x1": 25, "y1": 31, "thickness": 0.75},
                {"orientation": "v", "kind": "internal", "x0": 14, "y0": 3, "x1": 14, "y1": 31, "thickness": 0.375},
            ],
            "openings": [
                {"kind": "main_door", "x": 25, "y": 8, "xEnd": 25, "yEnd": 11.5},
                {"kind": "window", "x": 25, "y": 19, "xEnd": 25, "yEnd": 22},
            ],
        }
    ],
}


def _make_synthetic_plan_png() -> bytes:
    """Create a crisp 300x240 black-walls-on-white-bg floor plan image."""
    img = np.full((240, 300, 3), 255, dtype=np.uint8)
    # Outer walls
    cv2.rectangle(img, (30, 30), (270, 210), (0, 0, 0), 8)
    # Internal vertical wall
    cv2.line(img, (150, 30), (150, 210), (0, 0, 0), 6)
    # Internal horizontal wall
    cv2.line(img, (30, 120), (150, 120), (0, 0, 0), 6)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def test_hardware_detection():
    caps = detect_hardware_capabilities()
    assert caps["packages"]["shapely"] is True
    assert caps["packages"]["opencv"] is True
    assert "sdxl_recommended" in caps
    assert isinstance(caps["sdxl_status"], str)


def test_nlp_parser_residential_and_rental():
    res = parse_natural_language("30x40 ft east-facing 3BHK house with 2 bathrooms, pooja room, car parking and balcony")
    s = res["structured"]
    assert s["plot"]["width"] == 30.0
    assert s["plot"]["length"] == 40.0
    assert s["rooms"]["bedrooms"] == 3
    assert s["rooms"]["bathrooms"] == 2
    assert s["rooms"]["pooja_room"] == 1
    assert s["features"]["balcony"] is True
    assert s["preferences"]["entrance"] == "east"
    assert s["preferences"]["vastu"] is True

    rent = parse_natural_language("40x60 ft north-facing G+2 rental building with 2 units per floor external stair")
    rs = rent["structured"]
    assert rs["building_type"] == "rental"
    assert rs["floors"] == 3
    assert rs["rental"]["units_per_floor"] == 2
    assert rs["rental"]["stair_config"] == "external_common"


def test_shapely_constraint_engine_valid_and_invalid():
    ok_report = validate_candidate_with_shapely(SAMPLE_CANDIDATE)
    assert ok_report.valid is True
    assert ok_report.score >= 75.0
    assert ok_report.metrics["total_rooms"] == 5

    # Overlap test
    bad = json.loads(json.dumps(SAMPLE_CANDIDATE))
    bad["floors"][0]["rooms"][1]["x"] = 10  # overlaps master bedroom
    bad_report = validate_candidate_with_shapely(bad)
    assert bad_report.valid is False
    assert any("overlaps" in e for e in bad_report.errors)

    # Multi-floor missing stair test
    mf = json.loads(json.dumps(SAMPLE_CANDIDATE))
    mf["floors"].append(json.loads(json.dumps(mf["floors"][0])))
    mf["floors"][1]["name"] = "First Floor"
    mf_report = validate_candidate_with_shapely(mf)
    assert mf_report.valid is False
    assert any("staircase" in e.lower() for e in mf_report.errors)


def test_vectorizer_extracts_walls_and_svg():
    png = _make_synthetic_plan_png()
    out = vectorize_image_bytes(png, title="Unit Test Plan")
    assert out["wall_count"] >= 4
    assert out["corner_count"] >= 4
    assert "<svg" in out["svg"] and 'data-layer="walls"' in out["svg"]


def test_exporters_produce_valid_outputs():
    svg = export_editable_svg(SAMPLE_CANDIDATE, 0)
    assert "<svg" in svg and 'id="walls"' in svg and 'id="rooms"' in svg and 'id="doors"' in svg

    dxf = export_dxf(SAMPLE_CANDIDATE, 0)
    assert "AC1015" in dxf and "ENTITIES" in dxf and "EOF" in dxf and "WALLS" in dxf

    obj = export_obj(SAMPLE_CANDIDATE)
    assert "o walls" in obj and "\nv " in obj and "\nvn " in obj and "\nf " in obj

    gltf_str = export_gltf(SAMPLE_CANDIDATE)
    gltf = json.loads(gltf_str)
    assert gltf["asset"]["version"] == "2.0"
    assert len(gltf["meshes"]) >= 3
    assert gltf["buffers"][0]["uri"].startswith("data:application/octet-stream;base64,")


def test_fastapi_end_to_end_async_job():
    client = TestClient(app)

    h = client.get("/api/health")
    assert h.status_code == 200
    assert h.json()["ok"] is True

    p = client.post("/api/parse", json={"text": "35x50 west-facing G+1 4BHK with pooja and bike parking"})
    assert p.status_code == 200
    assert p.json()["structured"]["floors"] == 2

    png = _make_synthetic_plan_png()
    v = client.post("/api/vectorize", files={"file": ("plan.png", png, "image/png")})
    assert v.status_code == 200
    assert v.json()["wall_count"] >= 4

    start = client.post(
        "/api/generate",
        json={
            "plot": {"width": 30, "length": 40, "unit": "feet", "shape": "rectangular"},
            "floors": 1,
            "building_type": "individual",
            "rooms": {"bedrooms": 2, "bathrooms": 1, "kitchen": 1, "living_room": 1, "dining_room": 0},
            "features": {"parking": True, "parking_type": "single_car", "balcony": False, "staircase": False},
            "preferences": {"vastu": True, "entrance": "east"},
            "use_sdxl": False,
            "export_formats": ["svg", "dxf", "obj", "gltf", "json"],
            "candidate_plan": SAMPLE_CANDIDATE,
        },
    )
    assert start.status_code == 200
    job_id = start.json()["job_id"]

    job_data = None
    for _ in range(30):
        time.sleep(0.1)
        jr = client.get(f"/api/jobs/{job_id}")
        assert jr.status_code == 200
        job_data = jr.json()
        if job_data["status"] in ("completed", "failed"):
            break

    assert job_data is not None and job_data["status"] == "completed"
    assert job_data["validation"]["valid"] is True
    assert len(job_data["files"]) >= 5

    # Verify every exported file downloads cleanly and is non-empty
    for f in job_data["files"]:
        fr = client.get(f["url"])
        assert fr.status_code == 200
        assert len(fr.content) > 50
